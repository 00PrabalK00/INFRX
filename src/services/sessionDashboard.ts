import { mkdir, readFile, readdir, stat, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { HOME_DIR, SESSION_DIR } from "../utils/paths.js";

// Background sessions + dashboard.
//
// A "background session" is a detached agent run identified by a stable
// id. Its lifecycle markers live at ~/.infrencex/bg/<id>/:
//
//   meta.json   — { id, prompt, workspace, started_at, model, status }
//   pid         — process id (when running)
//   stdout.log  — captured stdout
//   stderr.log  — captured stderr
//
// Status transitions: running → finished | failed | killed | paused.
// We never block on completion; the dashboard polls these files.

export const BG_ROOT = path.join(HOME_DIR, "bg");

export type BgStatus = "running" | "finished" | "failed" | "killed" | "paused";

export interface BgSession {
  id: string;
  prompt: string;
  workspace: string;
  model?: string;
  started_at: string;
  status: BgStatus;
  pid?: number;
  exit_code?: number;
  finished_at?: string;
}

async function ensureRoot(): Promise<void> {
  await mkdir(BG_ROOT, { recursive: true, mode: 0o700 });
}

function dir(id: string): string {
  return path.join(BG_ROOT, id);
}

async function exists(p: string): Promise<boolean> {
  try { await stat(p); return true; } catch { return false; }
}

export async function listBgSessions(): Promise<BgSession[]> {
  await ensureRoot();
  let entries;
  try { entries = await readdir(BG_ROOT, { withFileTypes: true }); } catch { return []; }
  const out: BgSession[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const meta = path.join(dir(entry.name), "meta.json");
    try {
      const text = await readFile(meta, "utf8");
      const session = JSON.parse(text) as BgSession;
      // Probe the pid: if the process no longer exists and status was
      // still "running", mark it finished/failed using the exit_code
      // file the wrapper drops on termination.
      if (session.status === "running" && session.pid) {
        if (!processAlive(session.pid)) {
          const codeFile = path.join(dir(entry.name), "exit_code");
          let exitCode = 0;
          try { exitCode = Number((await readFile(codeFile, "utf8")).trim()) || 0; } catch { /* default 0 */ }
          session.status = exitCode === 0 ? "finished" : "failed";
          session.exit_code = exitCode;
          session.finished_at = new Date().toISOString();
          await writeFile(meta, JSON.stringify(session, null, 2) + "\n", { mode: 0o600 });
        }
      }
      out.push(session);
    } catch {
      // skip corrupt
    }
  }
  out.sort((a, b) => b.started_at.localeCompare(a.started_at));
  return out;
}

function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

// Launch a detached background agent run by spawning a new `infrencex
// exec` process. We keep this CLI-agnostic — anything that takes a
// prompt and runs to completion works.
export async function spawnBgSession(opts: { prompt: string; workspace: string; model?: string; label?: string }): Promise<BgSession> {
  await ensureRoot();
  const id = await import("node:crypto").then((m) => m.randomUUID());
  await mkdir(dir(id), { recursive: true, mode: 0o700 });
  const stdoutPath = path.join(dir(id), "stdout.log");
  const stderrPath = path.join(dir(id), "stderr.log");
  const metaPath   = path.join(dir(id), "meta.json");
  const exitPath   = path.join(dir(id), "exit_code");
  // Use the running CLI binary if we can resolve argv[1], else fall back
  // to `infrencex` on PATH.
  const binary = process.execPath;
  const cliEntry = process.argv[1] ?? "infrencex";
  const args = ["exec", opts.prompt];
  const env: NodeJS.ProcessEnv = { ...process.env, INFRENCEX_BG_ID: id };
  if (opts.model) env.INFRENCEX_MODEL = opts.model;
  const child = spawn(binary, [cliEntry, ...args], {
    cwd: opts.workspace,
    env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const { createWriteStream } = await import("node:fs");
  const out = createWriteStream(stdoutPath, { mode: 0o600 });
  const err = createWriteStream(stderrPath, { mode: 0o600 });
  child.stdout.pipe(out);
  child.stderr.pipe(err);
  child.on("close", async (code) => {
    try { await writeFile(exitPath, String(code ?? 0), { mode: 0o600 }); } catch { /* ignore */ }
  });
  child.unref();
  const session: BgSession = {
    id,
    prompt: opts.prompt,
    workspace: opts.workspace,
    model: opts.model,
    started_at: new Date().toISOString(),
    status: "running",
    pid: child.pid,
  };
  await writeFile(metaPath, JSON.stringify(session, null, 2) + "\n", { mode: 0o600 });
  return session;
}

export async function killBgSession(id: string, signal: NodeJS.Signals = "SIGTERM"): Promise<{ ok: boolean }> {
  const session = await loadBg(id);
  if (!session) return { ok: false };
  if (!session.pid) return { ok: false };
  try {
    process.kill(session.pid, signal);
    session.status = "killed";
    session.finished_at = new Date().toISOString();
    await writeFile(path.join(dir(id), "meta.json"), JSON.stringify(session, null, 2) + "\n", { mode: 0o600 });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

export async function loadBg(id: string): Promise<BgSession | null> {
  try {
    return JSON.parse(await readFile(path.join(dir(id), "meta.json"), "utf8")) as BgSession;
  } catch {
    return null;
  }
}

export async function readBgOutput(id: string, kind: "stdout" | "stderr" = "stdout", bytes = 8000): Promise<string> {
  const file = path.join(dir(id), kind === "stdout" ? "stdout.log" : "stderr.log");
  try {
    const text = await readFile(file, "utf8");
    return text.length > bytes ? text.slice(-bytes) : text;
  } catch {
    return "";
  }
}

export async function destroyBg(id: string): Promise<{ ok: boolean }> {
  try { await rm(dir(id), { recursive: true, force: true }); return { ok: true }; } catch { return { ok: false }; }
}

// A combined view: persisted CLI sessions + background sessions for
// the workspace.
export interface DashboardEntry {
  kind: "interactive" | "background";
  id: string;
  workspace: string;
  status: BgStatus | "saved";
  updated_at: string;
  prompt_or_label: string;
  model?: string;
}

export async function dashboard(workspace?: string): Promise<DashboardEntry[]> {
  const [bgList, interactiveEntries] = await Promise.all([
    listBgSessions(),
    listInteractive(),
  ]);
  const out: DashboardEntry[] = [];
  for (const session of bgList) {
    if (workspace && session.workspace !== workspace) continue;
    out.push({
      kind: "background",
      id: session.id,
      workspace: session.workspace,
      status: session.status,
      updated_at: session.finished_at ?? session.started_at,
      prompt_or_label: session.prompt.slice(0, 120),
      model: session.model,
    });
  }
  for (const session of interactiveEntries) {
    if (workspace && session.workspace !== workspace) continue;
    out.push({
      kind: "interactive",
      id: session.id,
      workspace: session.workspace,
      status: "saved",
      updated_at: session.updated_at ?? session.started_at,
      prompt_or_label: `(interactive · ${session.messages} msgs)`,
      model: session.model,
    });
  }
  out.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  return out;
}

interface InteractiveMeta {
  id: string;
  started_at: string;
  updated_at?: string;
  workspace: string;
  model: string;
  messages: number;
}

async function listInteractive(): Promise<InteractiveMeta[]> {
  try {
    const entries = await readdir(SESSION_DIR, { withFileTypes: true });
    const out: InteractiveMeta[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      try {
        const text = await readFile(path.join(SESSION_DIR, entry.name), "utf8");
        const data = JSON.parse(text);
        out.push({
          id: data.id,
          started_at: data.created_at,
          updated_at: data.updated_at,
          workspace: data.workspace,
          model: data.model,
          messages: Array.isArray(data.messages) ? data.messages.length : 0,
        });
      } catch {
        // skip corrupt
      }
    }
    return out;
  } catch {
    return [];
  }
}

// Helper so the dashboard table can be rendered identically from CLI,
// remote control bridge, or future GUI.
export function renderDashboard(entries: DashboardEntry[]): string {
  if (!entries.length) return "(no sessions)";
  const rows = entries.map((entry) => {
    const id = entry.id.slice(0, 8);
    const kind = entry.kind === "background" ? "bg" : "ix";
    return `${id}  ${kind}  ${String(entry.status).padEnd(10)}  ${entry.updated_at}  ${entry.prompt_or_label}`;
  });
  return rows.join("\n");
}

void exists; // kept for future readiness probe
