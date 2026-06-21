import { mkdir, readFile, readdir, stat, writeFile, copyFile, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { spawn } from "node:child_process";
import { CHECKPOINT_DIR } from "../utils/paths.js";

// Checkpoints + rewind.
//
// Before a meaningful change the agent (or the user) creates a
// checkpoint that snapshots the workspace's tracked file state. Two
// engines:
//
//   - git    : if the workspace is a git repo, we record the current
//              HEAD ref + status (preferred — cheap, native, no copy).
//   - blob   : if not, we copy every file listed in `paths` into the
//              checkpoint dir. Capped at 200 files / 20 MB total.
//
// Rewind restores file contents from the checkpoint. Git checkpoints
// can also be rewound through `git checkout <ref>` if the user wants
// (we never force; ask first for git ops).

export interface Checkpoint {
  id: string;
  created_at: string;
  workspace: string;
  label: string;
  engine: "git" | "blob";
  // git engine
  head_ref?: string;
  status_porcelain?: string;
  // blob engine
  paths?: string[];           // workspace-relative
  blob_count?: number;
  blob_bytes?: number;
  notes?: string;
}

async function ensureRoot(): Promise<void> {
  await mkdir(CHECKPOINT_DIR, { recursive: true, mode: 0o700 });
}

function checkpointDir(id: string): string {
  return path.join(CHECKPOINT_DIR, id);
}

function metaFile(id: string): string {
  return path.join(checkpointDir(id), "checkpoint.json");
}

function blobDir(id: string): string {
  return path.join(checkpointDir(id), "blob");
}

function exec(cmd: string, args: string[], cwd: string, timeoutMs = 20_000): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (chunk) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk) => (stderr += chunk.toString()));
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code: typeof code === "number" ? code : -1 });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ stdout, stderr: String(error.message), code: -1 });
    });
  });
}

async function isGit(workspace: string): Promise<boolean> {
  const { code } = await exec("git", ["rev-parse", "--is-inside-work-tree"], workspace, 5_000);
  return code === 0;
}

const BLOB_FILE_LIMIT = 200;
const BLOB_TOTAL_LIMIT = 20 * 1024 * 1024;

async function snapshotBlobs(workspace: string, paths: string[], dest: string): Promise<{ paths: string[]; bytes: number }> {
  await mkdir(dest, { recursive: true, mode: 0o700 });
  let bytes = 0;
  const stored: string[] = [];
  for (const rel of paths) {
    if (stored.length >= BLOB_FILE_LIMIT || bytes >= BLOB_TOTAL_LIMIT) break;
    const src = path.join(workspace, rel);
    let info;
    try { info = await stat(src); } catch { continue; }
    if (!info.isFile()) continue;
    if (info.size > 2 * 1024 * 1024) continue;
    const target = path.join(dest, rel);
    await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    await copyFile(src, target);
    stored.push(rel);
    bytes += info.size;
  }
  return { paths: stored, bytes };
}

export interface CreateCheckpointOptions {
  workspace: string;
  label: string;
  paths?: string[];
  notes?: string;
  prefer_engine?: "auto" | "git" | "blob";
}

export async function createCheckpoint(options: CreateCheckpointOptions): Promise<Checkpoint> {
  await ensureRoot();
  const id = randomUUID();
  await mkdir(checkpointDir(id), { recursive: true, mode: 0o700 });
  const prefer = options.prefer_engine ?? "auto";
  let engine: "git" | "blob" = "blob";
  if (prefer !== "blob" && (await isGit(options.workspace))) engine = "git";

  const cp: Checkpoint = {
    id,
    created_at: new Date().toISOString(),
    workspace: options.workspace,
    label: options.label,
    engine,
    notes: options.notes,
  };

  if (engine === "git") {
    const head = await exec("git", ["rev-parse", "HEAD"], options.workspace, 5_000);
    const status = await exec("git", ["status", "--porcelain"], options.workspace, 5_000);
    cp.head_ref = head.stdout.trim() || undefined;
    cp.status_porcelain = status.stdout;
    // Also snapshot the diff so we can replay even if HEAD moves later.
    const diff = await exec("git", ["diff", "--no-color"], options.workspace, 10_000);
    await writeFile(path.join(checkpointDir(id), "working-diff.patch"), diff.stdout, { mode: 0o600 });
  } else {
    let targets = options.paths;
    if (!targets || !targets.length) {
      // Fallback: snapshot every file under the workspace root that
      // matches a reasonable code/file extension. Capped above.
      targets = await listCandidatePaths(options.workspace);
    }
    const result = await snapshotBlobs(options.workspace, targets, blobDir(id));
    cp.paths = result.paths;
    cp.blob_count = result.paths.length;
    cp.blob_bytes = result.bytes;
  }

  await writeFile(metaFile(id), JSON.stringify(cp, null, 2) + "\n", { mode: 0o600 });
  return cp;
}

async function listCandidatePaths(workspace: string): Promise<string[]> {
  const out: string[] = [];
  const stack: string[] = [workspace];
  const IGNORE = new Set(["node_modules", ".git", "dist", "build", ".next", "coverage", ".cache", "target"]);
  while (stack.length && out.length < BLOB_FILE_LIMIT * 2) {
    const dir = stack.pop()!;
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (entry.name.startsWith(".") && entry.name !== ".infrencex") continue;
      if (IGNORE.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) out.push(path.relative(workspace, full));
    }
  }
  return out;
}

export async function listCheckpoints(workspace?: string): Promise<Checkpoint[]> {
  await ensureRoot();
  let entries;
  try { entries = await readdir(CHECKPOINT_DIR, { withFileTypes: true }); } catch { return []; }
  const out: Checkpoint[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const text = await readFile(metaFile(entry.name), "utf8");
      const cp = JSON.parse(text) as Checkpoint;
      if (workspace && cp.workspace !== workspace) continue;
      out.push(cp);
    } catch { /* skip */ }
  }
  out.sort((a, b) => b.created_at.localeCompare(a.created_at));
  return out;
}

export async function loadCheckpoint(id: string): Promise<Checkpoint | null> {
  try {
    return JSON.parse(await readFile(metaFile(id), "utf8")) as Checkpoint;
  } catch {
    return null;
  }
}

export interface RewindResult {
  ok: boolean;
  restored: number;
  message: string;
}

export async function rewindCheckpoint(id: string, opts: { dry_run?: boolean } = {}): Promise<RewindResult> {
  const cp = await loadCheckpoint(id);
  if (!cp) return { ok: false, restored: 0, message: `checkpoint ${id} not found` };
  if (cp.engine === "git") {
    return {
      ok: true,
      restored: 0,
      message: [
        `Git checkpoint at ${cp.head_ref?.slice(0, 8) ?? "?"}.`,
        `To rewind hard:    git reset --hard ${cp.head_ref}`,
        `To inspect only:   git diff ${cp.head_ref} HEAD`,
        `Saved working diff: ${path.join(checkpointDir(id), "working-diff.patch")}`,
      ].join("\n"),
    };
  }
  if (cp.engine === "blob") {
    let restored = 0;
    for (const rel of cp.paths ?? []) {
      const src = path.join(blobDir(id), rel);
      const dest = path.join(cp.workspace, rel);
      if (opts.dry_run) { restored++; continue; }
      try {
        await mkdir(path.dirname(dest), { recursive: true });
        await copyFile(src, dest);
        restored++;
      } catch {
        // skip
      }
    }
    return { ok: true, restored, message: opts.dry_run ? `Would restore ${restored} files.` : `Restored ${restored} files.` };
  }
  return { ok: false, restored: 0, message: `unknown engine on checkpoint ${id}` };
}

export async function destroyCheckpoint(id: string): Promise<{ ok: boolean }> {
  try {
    await rm(checkpointDir(id), { recursive: true, force: true });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}
