import { mkdir, appendFile, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { HOME_DIR } from "../utils/paths.js";

// Event channels.
//
// External systems push events at the agent over the IDE bridge or a
// dedicated webhook endpoint; we land them in a per-workspace inbox so
// the agent can react in its main loop, in a background session, or
// during the next /recap.
//
// Channel kinds:
//
//   - github  : issue / pull-request / comment / push payloads
//   - slack   : message / mention payloads
//   - gitlab  : webhook payloads (push / merge_request / note)
//   - chat    : generic chat-like event with text + author
//   - custom  : arbitrary JSON; used by org-specific integrations
//
// Inbox storage: ~/.infrencex/events/<channel>.jsonl
//
// An allowlist file (~/.infrencex/event-channels.json) can restrict
// which channels are accepted — enterprises lock this down so a
// random webhook can't push into the queue.

export type ChannelKind = "github" | "slack" | "gitlab" | "chat" | "custom";

export interface ChannelEvent {
  id: string;
  channel: ChannelKind;
  received_at: string;
  source: string;        // origin tag (slack channel name, github repo, etc.)
  workspace?: string;
  title: string;
  body: string;
  payload?: Record<string, unknown>;
}

const EVENT_DIR = path.join(HOME_DIR, "events");
const ALLOWLIST_FILE = path.join(HOME_DIR, "event-channels.json");

async function ensureDir(): Promise<void> {
  await mkdir(EVENT_DIR, { recursive: true, mode: 0o700 });
}

async function isAllowed(channel: ChannelKind, source: string): Promise<boolean> {
  try {
    const raw = await readFile(ALLOWLIST_FILE, "utf8");
    const parsed = JSON.parse(raw) as { allow?: Array<{ channel: ChannelKind; source?: string }>; deny?: Array<{ channel: ChannelKind; source?: string }> };
    const denyHit = (parsed.deny ?? []).some((rule) => rule.channel === channel && (!rule.source || rule.source === source));
    if (denyHit) return false;
    const allow = parsed.allow ?? [];
    if (!allow.length) return true;
    return allow.some((rule) => rule.channel === channel && (!rule.source || rule.source === source));
  } catch {
    // No allowlist configured → accept by default. Admins can lock it
    // down by dropping the file in place.
    return true;
  }
}

export async function ingestEvent(event: ChannelEvent): Promise<{ ok: boolean; reason?: string }> {
  if (!(await isAllowed(event.channel, event.source))) {
    return { ok: false, reason: `channel ${event.channel}/${event.source} not in allowlist` };
  }
  await ensureDir();
  const line = JSON.stringify(event) + "\n";
  await appendFile(path.join(EVENT_DIR, `${event.channel}.jsonl`), line, { mode: 0o600 });
  return { ok: true };
}

export async function readInbox(channel: ChannelKind, limit = 50): Promise<ChannelEvent[]> {
  try {
    const text = await readFile(path.join(EVENT_DIR, `${channel}.jsonl`), "utf8");
    const lines = text.split(/\r?\n/).filter(Boolean).slice(-limit);
    return lines.map((line) => JSON.parse(line) as ChannelEvent);
  } catch {
    return [];
  }
}

export async function inboxTotals(): Promise<Record<ChannelKind, number>> {
  await ensureDir();
  const totals: Record<ChannelKind, number> = { github: 0, slack: 0, gitlab: 0, chat: 0, custom: 0 };
  try {
    const entries = await readdir(EVENT_DIR, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      const channel = entry.name.replace(/\.jsonl$/, "") as ChannelKind;
      if (!(channel in totals)) continue;
      const text = await readFile(path.join(EVENT_DIR, entry.name), "utf8");
      totals[channel] = text.split(/\r?\n/).filter(Boolean).length;
    }
  } catch {
    // ignore
  }
  return totals;
}

// Normalizers for the most common payload shapes — let webhook
// handlers drop the raw envelope on us and we'll surface a sensible
// title/body the agent can read without re-parsing each service's
// schema.
export function normalizeGithub(payload: any): { title: string; body: string; source: string } {
  if (payload?.issue) {
    return {
      title: `${payload.action ?? "?"} issue #${payload.issue.number}: ${payload.issue.title}`,
      body: payload.issue.body ?? "",
      source: payload.repository?.full_name ?? "github",
    };
  }
  if (payload?.pull_request) {
    return {
      title: `${payload.action ?? "?"} PR #${payload.pull_request.number}: ${payload.pull_request.title}`,
      body: payload.pull_request.body ?? "",
      source: payload.repository?.full_name ?? "github",
    };
  }
  if (payload?.comment) {
    return {
      title: `${payload.action ?? "?"} comment by ${payload.comment.user?.login ?? "?"}`,
      body: payload.comment.body ?? "",
      source: payload.repository?.full_name ?? "github",
    };
  }
  return { title: `event ${payload?.action ?? "?"}`, body: JSON.stringify(payload ?? {}).slice(0, 4000), source: payload?.repository?.full_name ?? "github" };
}

export function normalizeSlack(payload: any): { title: string; body: string; source: string } {
  if (payload?.event?.type === "app_mention" || payload?.event?.type === "message") {
    return {
      title: `slack #${payload.event.channel ?? "?"} from ${payload.event.user ?? "?"}`,
      body: payload.event.text ?? "",
      source: payload.team_id ?? "slack",
    };
  }
  return { title: `slack ${payload?.event?.type ?? "?"}`, body: JSON.stringify(payload?.event ?? {}).slice(0, 4000), source: payload?.team_id ?? "slack" };
}

export function normalizeGitlab(payload: any): { title: string; body: string; source: string } {
  if (payload?.object_kind === "merge_request") {
    return {
      title: `${payload.object_attributes?.action ?? "?"} MR !${payload.object_attributes?.iid}: ${payload.object_attributes?.title}`,
      body: payload.object_attributes?.description ?? "",
      source: payload.project?.path_with_namespace ?? "gitlab",
    };
  }
  if (payload?.object_kind === "note") {
    return {
      title: `comment on ${payload.merge_request?.title ?? payload.issue?.title ?? "?"}`,
      body: payload.object_attributes?.note ?? "",
      source: payload.project?.path_with_namespace ?? "gitlab",
    };
  }
  if (payload?.object_kind === "push") {
    return {
      title: `push ${payload.commits?.length ?? 0} commits to ${payload.ref}`,
      body: (payload.commits ?? []).map((commit: any) => `- ${commit.id.slice(0, 7)} ${commit.message?.split("\n")[0] ?? ""}`).join("\n"),
      source: payload.project?.path_with_namespace ?? "gitlab",
    };
  }
  return { title: `gitlab ${payload?.object_kind ?? "?"}`, body: JSON.stringify(payload ?? {}).slice(0, 4000), source: payload?.project?.path_with_namespace ?? "gitlab" };
}
