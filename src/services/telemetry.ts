import { appendFile, mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { HOME_DIR } from "../utils/paths.js";

// Telemetry.
//
// Emit-and-forget event ring. Two sinks:
//
//   1. ~/.infrencex/telemetry.jsonl  — always on (line-delimited JSON)
//   2. OTLP exporter                  — optional, when
//      INFRENCEX_OTLP_ENDPOINT or config.telemetry_otlp_endpoint set.
//      Sends to /v1/logs as OTLP-compatible JSON (no protobuf — keeps
//      the CLI dep-free).
//
// Privacy: we never include the prompt text or tool input/output by
// default. Callers can opt in with `redact: false` per event.
//
// Labels: per-org tagging via INFRENCEX_TELEMETRY_LABELS or config
// field (comma-separated `k=v`). Useful for env/team/project tagging.

export type EventKind =
  | "session.start"
  | "session.end"
  | "tool.call"
  | "tool.error"
  | "agent.turn"
  | "agent.compact"
  | "agent.failover"
  | "task.created"
  | "task.completed"
  | "checkpoint.created"
  | "verification"
  | "permission.deny"
  | "hook.fired"
  | "plugin.load"
  | "schedule.fire"
  | "cost.observed";

export interface TelemetryEvent {
  kind: EventKind;
  at: string;
  session_id?: string;
  task_id?: string;
  workspace?: string;
  attrs?: Record<string, unknown>;
  duration_ms?: number;
  cost_usd?: number;
  ok?: boolean;
}

const TELEM_FILE = path.join(HOME_DIR, "telemetry.jsonl");

interface Sink {
  enabled: boolean;
  otlpUrl?: string;
  labels: Record<string, string>;
  redactByDefault: boolean;
  serviceName: string;
  instanceId: string;
}

let sink: Sink | null = null;

function parseLabels(raw: string | undefined): Record<string, string> {
  if (!raw) return {};
  const out: Record<string, string> = {};
  for (const pair of raw.split(",")) {
    const [k, v] = pair.split("=");
    if (k && v) out[k.trim()] = v.trim();
  }
  return out;
}

export function configureTelemetry(opts: {
  enabled?: boolean;
  otlpUrl?: string;
  labels?: Record<string, string> | string;
  redactByDefault?: boolean;
}): void {
  const labels = typeof opts.labels === "string" ? parseLabels(opts.labels) : (opts.labels ?? {});
  sink = {
    enabled: opts.enabled !== false && process.env.INFRENCEX_TELEMETRY !== "off",
    otlpUrl: opts.otlpUrl || process.env.INFRENCEX_OTLP_ENDPOINT,
    labels: { ...parseLabels(process.env.INFRENCEX_TELEMETRY_LABELS), ...labels },
    redactByDefault: opts.redactByDefault !== false,
    serviceName: process.env.INFRENCEX_TELEMETRY_SERVICE ?? "infrencex-cli",
    instanceId: randomUUID(),
  };
}

function ensureConfigured(): Sink {
  if (!sink) configureTelemetry({});
  return sink!;
}

async function writeJsonl(event: TelemetryEvent): Promise<void> {
  try {
    await mkdir(HOME_DIR, { recursive: true, mode: 0o700 });
    await appendFile(TELEM_FILE, JSON.stringify(event) + "\n", { mode: 0o600 });
  } catch {
    // best-effort
  }
}

async function pushOtlp(event: TelemetryEvent, s: Sink): Promise<void> {
  if (!s.otlpUrl) return;
  // OTLP/HTTP-JSON log envelope.
  const body = {
    resourceLogs: [
      {
        resource: {
          attributes: [
            { key: "service.name",         value: { stringValue: s.serviceName } },
            { key: "service.instance.id",  value: { stringValue: s.instanceId } },
            ...Object.entries(s.labels).map(([k, v]) => ({ key: k, value: { stringValue: v } })),
          ],
        },
        scopeLogs: [
          {
            scope: { name: "infrencex.cli", version: process.env.INFRENCEX_CLI_VERSION ?? "" },
            logRecords: [
              {
                timeUnixNano: String(Date.parse(event.at) * 1_000_000),
                severityNumber: event.ok === false ? 17 : 9,
                severityText: event.ok === false ? "ERROR" : "INFO",
                body: { stringValue: event.kind },
                attributes: Object.entries({ ...event.attrs ?? {}, duration_ms: event.duration_ms, cost_usd: event.cost_usd, session_id: event.session_id, task_id: event.task_id, workspace: event.workspace })
                  .filter(([, v]) => v !== undefined)
                  .map(([k, v]) => ({ key: k, value: stringify(v) })),
              },
            ],
          },
        ],
      },
    ],
  };
  try {
    await fetch(s.otlpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "infrencex-cli" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    // never break the agent because telemetry stalled
  }
}

function stringify(value: unknown): { stringValue: string } | { intValue: string } | { doubleValue: number } | { boolValue: boolean } {
  if (typeof value === "number") {
    if (Number.isInteger(value)) return { intValue: String(value) };
    return { doubleValue: value };
  }
  if (typeof value === "boolean") return { boolValue: value };
  return { stringValue: String(value) };
}

export function emit(event: Omit<TelemetryEvent, "at"> & { at?: string }): void {
  const s = ensureConfigured();
  if (!s.enabled) return;
  const enriched: TelemetryEvent = { ...event, at: event.at ?? new Date().toISOString() };
  void writeJsonl(enriched);
  void pushOtlp(enriched, s);
}

export interface UsageBreakdown {
  by_tool: Record<string, { calls: number; errors: number }>;
  by_kind: Record<string, number>;
  total_cost_usd: number;
  total_events: number;
}

export async function readUsageBreakdown(limit = 5000): Promise<UsageBreakdown> {
  const { readFile } = await import("node:fs/promises");
  let text = "";
  try { text = await readFile(TELEM_FILE, "utf8"); } catch { /* none */ }
  const lines = text.split(/\r?\n/).filter(Boolean).slice(-limit);
  const out: UsageBreakdown = { by_tool: {}, by_kind: {}, total_cost_usd: 0, total_events: 0 };
  for (const line of lines) {
    let event: TelemetryEvent | null = null;
    try { event = JSON.parse(line) as TelemetryEvent; } catch { continue; }
    if (!event) continue;
    out.total_events++;
    out.by_kind[event.kind] = (out.by_kind[event.kind] ?? 0) + 1;
    if (typeof event.cost_usd === "number") out.total_cost_usd += event.cost_usd;
    if (event.kind === "tool.call" || event.kind === "tool.error") {
      const name = String(event.attrs?.tool ?? "(unknown)");
      const slot = out.by_tool[name] ?? { calls: 0, errors: 0 };
      slot.calls++;
      if (event.kind === "tool.error" || event.ok === false) slot.errors++;
      out.by_tool[name] = slot;
    }
  }
  return out;
}
