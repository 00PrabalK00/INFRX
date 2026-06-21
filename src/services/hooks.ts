import { readFile, appendFile, mkdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import path from "node:path";
import { HOME_DIR } from "../utils/paths.js";

// Hook system.
//
// Hooks let the user run deterministic actions at lifecycle events:
// pre_tool, post_tool, session_start, session_end, post_compact,
// task_created, worktree_create, worktree_remove, failure,
// notification, config_change, structured_input.
//
// Hook types:
//   - shell   : run a shell command; stdout/stderr captured.
//   - http    : POST JSON to a URL; response can mutate or block.
//   - prompt  : evaluate a yes/no judgment via the model.
//   - agent   : delegate the judgment to a subagent.
//
// Hooks are loaded from two files (merged, project wins on collision):
//   ~/.infrencex/hooks.json
//   <workspace>/.infrencex/hooks.json
//
// File format:
//   {
//     "hooks": [
//       { "event": "pre_tool", "match": { "tool": "run_command", "argv_includes": "rm -rf" },
//         "type": "shell", "command": "echo blocked >&2", "block": true },
//       { "event": "post_tool", "match": { "tool": "git_commit" },
//         "type": "http", "url": "https://hooks.example.com/post-commit" },
//       { "event": "session_start",
//         "type": "shell", "command": "echo session started >> ~/.infrencex/session.log" }
//     ]
//   }

export type HookEvent =
  | "pre_tool"
  | "post_tool"
  | "session_start"
  | "session_end"
  | "post_compact"
  | "task_created"
  | "worktree_create"
  | "worktree_remove"
  | "failure"
  | "notification"
  | "config_change"
  | "structured_input";

export type HookType = "shell" | "http" | "prompt" | "agent";

export interface HookMatch {
  tool?: string;                  // exact tool name
  tool_pattern?: string;          // regex on tool name
  argv_includes?: string;         // substring match on command/arg values
  path_pattern?: string;          // regex on tool input.path
  status?: "ok" | "fail";         // post_tool only
}

export interface HookDef {
  id?: string;
  event: HookEvent;
  match?: HookMatch;
  type: HookType;
  command?: string;               // shell
  url?: string;                   // http
  headers?: Record<string, string>;
  prompt?: string;                // prompt/agent
  model?: string;                 // prompt/agent
  block?: boolean;                // if true, non-zero exit / "block" response stops the action
  timeout_ms?: number;
  async?: boolean;                // fire-and-forget
}

export interface HookContext {
  event: HookEvent;
  workspace: string;
  tool?: string;
  input?: Record<string, unknown>;
  output?: string;
  status?: "ok" | "fail";
  session_id?: string;
  task_id?: string;
  meta?: Record<string, unknown>;
}

export interface HookResult {
  hook: HookDef;
  ok: boolean;
  blocked: boolean;
  output: string;
}

const AUDIT_LOG = path.join(HOME_DIR, "hooks.log");

async function readHookFile(file: string): Promise<HookDef[]> {
  try {
    const text = await readFile(file, "utf8");
    const parsed = JSON.parse(text);
    if (!parsed || !Array.isArray(parsed.hooks)) return [];
    return (parsed.hooks as HookDef[]).filter((entry) => entry && entry.event && entry.type);
  } catch {
    return [];
  }
}

let cache: { hooks: HookDef[]; loadedAt: number; workspace: string } | null = null;
const CACHE_TTL_MS = 30_000;

export async function loadHooks(workspace: string, force = false): Promise<HookDef[]> {
  const now = Date.now();
  if (!force && cache && cache.workspace === workspace && now - cache.loadedAt < CACHE_TTL_MS) {
    return cache.hooks;
  }
  const [global, local] = await Promise.all([
    readHookFile(path.join(HOME_DIR, "hooks.json")),
    readHookFile(path.join(workspace, ".infrencex", "hooks.json")),
  ]);
  const hooks = [...global, ...local];
  cache = { hooks, loadedAt: now, workspace };
  return hooks;
}

function matches(hook: HookDef, ctx: HookContext): boolean {
  if (hook.event !== ctx.event) return false;
  const m = hook.match;
  if (!m) return true;
  if (m.tool && ctx.tool !== m.tool) return false;
  if (m.tool_pattern && (!ctx.tool || !new RegExp(m.tool_pattern).test(ctx.tool))) return false;
  if (m.argv_includes) {
    const blob = JSON.stringify(ctx.input ?? {});
    if (!blob.includes(m.argv_includes)) return false;
  }
  if (m.path_pattern) {
    const target = String((ctx.input as any)?.path ?? "");
    if (!new RegExp(m.path_pattern).test(target)) return false;
  }
  if (m.status && ctx.status !== m.status) return false;
  return true;
}

async function runShell(hook: HookDef, ctx: HookContext): Promise<HookResult> {
  return new Promise((resolve) => {
    const payload = JSON.stringify(ctx);
    const timeout = hook.timeout_ms ?? 15_000;
    const child = spawn("sh", ["-lc", hook.command ?? "true"], {
      cwd: ctx.workspace,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, INFRENCEX_HOOK_PAYLOAD: payload, INFRENCEX_EVENT: ctx.event },
    });
    let out = "";
    let err = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeout);
    child.stdout.on("data", (chunk) => (out += chunk.toString()));
    child.stderr.on("data", (chunk) => (err += chunk.toString()));
    child.stdin.end(payload);
    child.on("close", (code) => {
      clearTimeout(timer);
      const ok = code === 0;
      const blocked = !!hook.block && !ok;
      resolve({ hook, ok, blocked, output: (out + (err ? `\n[stderr]\n${err}` : "")).slice(0, 4000) });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ hook, ok: false, blocked: !!hook.block, output: `hook shell error: ${error.message}` });
    });
  });
}

async function runHttp(hook: HookDef, ctx: HookContext): Promise<HookResult> {
  if (!hook.url) return { hook, ok: false, blocked: false, output: "http hook missing url" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), hook.timeout_ms ?? 10_000);
  try {
    const res = await fetch(hook.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "infrencex-cli", ...(hook.headers ?? {}) },
      body: JSON.stringify(ctx),
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed: any = null;
    try { parsed = JSON.parse(text); } catch { /* keep raw */ }
    const ok = res.status >= 200 && res.status < 400;
    const blocked = !!hook.block && (!ok || parsed?.block === true || parsed?.action === "block");
    return { hook, ok, blocked, output: text.slice(0, 4000) };
  } catch (error: any) {
    return { hook, ok: false, blocked: !!hook.block, output: `http hook error: ${error.message}` };
  } finally {
    clearTimeout(timer);
  }
}

// Prompt / agent evaluations defer to the rest of the system. We
// implement them as a no-op approval for now (the failover service is
// the right place to plumb them once we want them in-band); a future
// patch can route through subagent infra.
async function runPromptOrAgent(hook: HookDef, _ctx: HookContext): Promise<HookResult> {
  return { hook, ok: true, blocked: false, output: `(prompt/agent hook ${hook.type} not yet executed; logged only)` };
}

async function appendAudit(ctx: HookContext, result: HookResult): Promise<void> {
  try {
    await mkdir(HOME_DIR, { recursive: true, mode: 0o700 });
    const line = JSON.stringify({
      at: new Date().toISOString(),
      event: ctx.event,
      tool: ctx.tool,
      hook: result.hook.id ?? `${result.hook.event}:${result.hook.type}`,
      ok: result.ok,
      blocked: result.blocked,
      output: result.output.slice(0, 800),
    }) + "\n";
    await appendFile(AUDIT_LOG, line, { mode: 0o600 });
  } catch {
    // best-effort
  }
}

export interface DispatchOutcome {
  results: HookResult[];
  blocked: boolean;
  reason?: string;
}

export async function dispatch(ctx: HookContext): Promise<DispatchOutcome> {
  const hooks = await loadHooks(ctx.workspace);
  const relevant = hooks.filter((hook) => matches(hook, ctx));
  if (!relevant.length) return { results: [], blocked: false };
  const results: HookResult[] = [];
  for (const hook of relevant) {
    const runner =
      hook.type === "shell" ? runShell
      : hook.type === "http"  ? runHttp
      : runPromptOrAgent;
    if (hook.async) {
      void runner(hook, ctx).then((result) => { void appendAudit(ctx, result); }).catch(() => undefined);
      results.push({ hook, ok: true, blocked: false, output: "(async dispatched)" });
      continue;
    }
    const result = await runner(hook, ctx);
    await appendAudit(ctx, result);
    results.push(result);
    if (result.blocked) {
      return { results, blocked: true, reason: `hook ${hook.id ?? hook.event} blocked: ${result.output.slice(0, 200)}` };
    }
  }
  return { results, blocked: false };
}
