import type { ToolModule } from "../types/index.js";
import {
  createSchedule,
  deleteSchedule,
  listSchedules,
  runDueSchedules,
} from "../services/schedules.js";
import {
  dashboard,
  destroyBg,
  killBgSession,
  listBgSessions,
  readBgOutput,
  spawnBgSession,
} from "../services/sessionDashboard.js";
import { ingestEvent, inboxTotals, normalizeGithub, normalizeGitlab, normalizeSlack, readInbox } from "../services/eventChannels.js";
import { readUsageBreakdown } from "../services/telemetry.js";
import { renderPairingHint, startIdeBridge } from "../services/ideBridge.js";

// Scheduled tasks ----------------------------------------------------

export const scheduleCreateTool: ToolModule = {
  name: "schedule_create",
  description: "Schedule a prompt to run once (run_at) or recurring (cron). Cron is 5-field POSIX-style. Returns the schedule id.",
  schema: {
    type: "object",
    required: ["label", "prompt", "kind"],
    properties: {
      label: { type: "string" },
      prompt: { type: "string" },
      kind: { type: "string", enum: ["once", "cron"] },
      run_at: { type: "string", description: "ISO timestamp (kind=once)." },
      cron: { type: "string", description: '5-field cron expression (kind=cron). Example: "0 8 * * *".' },
      model: { type: "string" },
      notes: { type: "string" },
    },
  },
  async run(input, ctx) {
    const schedule = await createSchedule({
      workspace: ctx.config.workspace,
      label: String(input.label),
      prompt: String(input.prompt),
      kind: input.kind as any,
      run_at: input.run_at ? String(input.run_at) : undefined,
      cron: input.cron ? String(input.cron) : undefined,
      model: input.model ? String(input.model) : undefined,
      notes: input.notes ? String(input.notes) : undefined,
    });
    return `created ${schedule.id} (next_run=${schedule.next_run ?? "?"})`;
  },
};

export const scheduleListTool: ToolModule = {
  name: "schedule_list",
  description: "List configured schedules.",
  schema: { type: "object", properties: {} },
  async run() {
    const items = await listSchedules();
    if (!items.length) return "(no schedules)";
    return items
      .map((entry) => `${entry.id.slice(0, 8)}  ${entry.kind.padEnd(4)}  next=${entry.next_run ?? "-"}  ${entry.enabled ? "on " : "off"}  ${entry.label}`)
      .join("\n");
  },
};

export const scheduleRunDueTool: ToolModule = {
  name: "schedule_run_due",
  description: "Run any schedules whose next_run has passed. The runner here only logs; pair with `infrencex schedule daemon` for execution.",
  schema: { type: "object", properties: {} },
  async run() {
    const fired = await runDueSchedules(async () => ({ ok: true, summary: "(tool-runner placeholder; daemon executes for real)" }));
    return fired.length ? JSON.stringify(fired, null, 2) : "(nothing due)";
  },
};

export const scheduleDeleteTool: ToolModule = {
  name: "schedule_delete",
  description: "Delete a schedule.",
  schema: { type: "object", required: ["id"], properties: { id: { type: "string" } } },
  async run(input) {
    const result = await deleteSchedule(String(input.id));
    return result.ok ? `deleted ${input.id}` : `not found ${input.id}`;
  },
};

// Background sessions ------------------------------------------------

export const bgStartTool: ToolModule = {
  name: "bg_start",
  description: "Spawn a detached background agent run. Returns the bg session id; use bg_output to read its log.",
  schema: {
    type: "object",
    required: ["prompt"],
    properties: { prompt: { type: "string" }, model: { type: "string" }, label: { type: "string" } },
  },
  async run(input, ctx) {
    const session = await spawnBgSession({
      prompt: String(input.prompt),
      workspace: ctx.config.workspace,
      model: input.model ? String(input.model) : undefined,
      label: input.label ? String(input.label) : undefined,
    });
    return `bg ${session.id} pid=${session.pid ?? "?"}`;
  },
};

export const bgListTool: ToolModule = {
  name: "bg_list",
  description: "List all background sessions across workspaces.",
  schema: { type: "object", properties: {} },
  async run() {
    const items = await listBgSessions();
    if (!items.length) return "(no background sessions)";
    return items
      .map((session) => `${session.id.slice(0, 8)}  ${session.status.padEnd(8)}  pid=${session.pid ?? "?"}  ${session.started_at}  ${session.prompt.slice(0, 60)}`)
      .join("\n");
  },
};

export const bgKillTool: ToolModule = {
  name: "bg_kill",
  description: "Send SIGTERM (or specified signal) to a background session.",
  schema: {
    type: "object",
    required: ["id"],
    properties: { id: { type: "string" }, signal: { type: "string" } },
  },
  async run(input) {
    const result = await killBgSession(String(input.id), (input.signal as NodeJS.Signals) ?? "SIGTERM");
    return result.ok ? `killed ${input.id}` : `kill failed: ${input.id}`;
  },
};

export const bgOutputTool: ToolModule = {
  name: "bg_output",
  description: "Tail the stdout / stderr log of a background session.",
  schema: {
    type: "object",
    required: ["id"],
    properties: { id: { type: "string" }, kind: { type: "string", enum: ["stdout", "stderr"] }, bytes: { type: "integer" } },
  },
  async run(input) {
    const text = await readBgOutput(String(input.id), (input.kind as any) ?? "stdout", Number(input.bytes ?? 8000));
    return text || "(no output)";
  },
};

export const bgDestroyTool: ToolModule = {
  name: "bg_destroy",
  description: "Delete a background session's logs + metadata.",
  schema: { type: "object", required: ["id"], properties: { id: { type: "string" } } },
  async run(input) {
    const result = await destroyBg(String(input.id));
    return result.ok ? `destroyed ${input.id}` : `failed ${input.id}`;
  },
};

export const sessionsDashboardTool: ToolModule = {
  name: "sessions_dashboard",
  description: "Show the combined dashboard of interactive + background sessions for the current workspace.",
  schema: { type: "object", properties: {} },
  async run(_input, ctx) {
    const entries = await dashboard(ctx.config.workspace);
    if (!entries.length) return "(no sessions)";
    return entries
      .map((entry) => `${entry.kind === "background" ? "bg" : "ix"}  ${entry.id.slice(0, 8)}  ${entry.status.padEnd(10)}  ${entry.updated_at}  ${entry.prompt_or_label}`)
      .join("\n");
  },
};

// Event channels -----------------------------------------------------

export const eventsTotalsTool: ToolModule = {
  name: "events_totals",
  description: "Count events in each channel inbox (github / slack / gitlab / chat / custom).",
  schema: { type: "object", properties: {} },
  async run() {
    const totals = await inboxTotals();
    return JSON.stringify(totals, null, 2);
  },
};

export const eventsReadTool: ToolModule = {
  name: "events_read",
  description: "Read recent events from a channel inbox.",
  schema: {
    type: "object",
    required: ["channel"],
    properties: { channel: { type: "string", enum: ["github", "slack", "gitlab", "chat", "custom"] }, limit: { type: "integer" } },
  },
  async run(input) {
    const items = await readInbox(input.channel as any, Number(input.limit ?? 20));
    if (!items.length) return "(empty)";
    return items
      .map((event) => `${event.received_at}  ${event.source}  ${event.title}\n  ${event.body.slice(0, 200)}`)
      .join("\n\n");
  },
};

export const eventsIngestTool: ToolModule = {
  name: "events_ingest",
  description: "Drop an event into a channel inbox. Normalizers handle github/slack/gitlab raw payloads; other channels need {title, body}.",
  schema: {
    type: "object",
    required: ["channel"],
    properties: {
      channel: { type: "string", enum: ["github", "slack", "gitlab", "chat", "custom"] },
      payload: { type: "object" },
      title: { type: "string" },
      body: { type: "string" },
      source: { type: "string" },
    },
  },
  async run(input, ctx) {
    let normalized = { title: String(input.title ?? ""), body: String(input.body ?? ""), source: String(input.source ?? input.channel) };
    if (input.channel === "github" && input.payload) normalized = normalizeGithub(input.payload);
    if (input.channel === "slack"  && input.payload) normalized = normalizeSlack(input.payload);
    if (input.channel === "gitlab" && input.payload) normalized = normalizeGitlab(input.payload);
    if (!normalized.title) throw new Error("title is required (or supply payload for github/slack/gitlab).");
    const id = await import("node:crypto").then((m) => m.randomUUID());
    const result = await ingestEvent({
      id,
      channel: input.channel as any,
      received_at: new Date().toISOString(),
      source: normalized.source,
      workspace: ctx.config.workspace,
      title: normalized.title,
      body: normalized.body,
      payload: input.payload as Record<string, unknown> | undefined,
    });
    return result.ok ? `ingested ${id}` : `rejected: ${result.reason}`;
  },
};

// Telemetry ----------------------------------------------------------

export const usageTool: ToolModule = {
  name: "usage_breakdown",
  description: "Aggregate the local telemetry log into tool / kind / cost totals.",
  schema: { type: "object", properties: { limit: { type: "integer" } } },
  async run(input) {
    const breakdown = await readUsageBreakdown(Number(input.limit ?? 5000));
    return JSON.stringify(breakdown, null, 2);
  },
};

// Bridge (IDE + remote control) --------------------------------------

let runningBridge: Awaited<ReturnType<typeof startIdeBridge>> | null = null;

export const bridgeStartTool: ToolModule = {
  name: "bridge_start",
  description: "Launch the local JSON-RPC bridge for IDE extensions, phone remote control, desktop preview. Prints the URL + token.",
  schema: {
    type: "object",
    properties: { port: { type: "integer" }, bind: { type: "string" } },
  },
  async run(input, ctx) {
    if (runningBridge) return `already running: ${runningBridge.url}`;
    runningBridge = await startIdeBridge(ctx.config, {
      port: input.port ? Number(input.port) : undefined,
      bind: input.bind ? String(input.bind) : undefined,
    });
    return renderPairingHint(runningBridge);
  },
};

export const bridgeStopTool: ToolModule = {
  name: "bridge_stop",
  description: "Stop the IDE / remote-control bridge.",
  schema: { type: "object", properties: {} },
  async run() {
    if (!runningBridge) return "(bridge not running)";
    await runningBridge.close();
    runningBridge = null;
    return "stopped";
  },
};

export const bridgeStatusTool: ToolModule = {
  name: "bridge_status",
  description: "Report current bridge status.",
  schema: { type: "object", properties: {} },
  async run() {
    return runningBridge
      ? renderPairingHint(runningBridge)
      : "(bridge not running — call bridge_start)";
  },
};
