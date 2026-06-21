import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import path from "node:path";
import { HOME_DIR } from "../utils/paths.js";
import { loadTask, saveTask } from "./taskStore.js";

// Per-task sandboxed execution environment.
//
// Each durable task can spin up an isolated workdir under
// ~/.infrencex/envs/<task-id>/. We materialize the repo into that dir
// using `git worktree add` when the workspace is a git repo, or a
// shallow clone for remote URLs, or a plain copy as last resort. The
// agent then runs commands inside that workdir so:
//
//   - failed experiments don't dirty the developer's working tree
//   - parallel tasks don't collide
//   - the env carries its own .env / setup state without polluting host
//   - we can record artifacts (logs, diffs, dependency cache) per task
//
// This is the goal's "safe execution environment with repo checkout,
// setup scripts, dependency cache, environment variables, secret
// boundaries, network policy, resource limits, logs and artifact
// storage" pillar. Network policy + true container isolation live in
// the gateway-side runner; this is the local equivalent every install
// gets for free.

export const ENV_ROOT = path.join(HOME_DIR, "envs");
export const ENV_LOG_LIMIT_BYTES = 256_000;

export interface TaskEnv {
  task_id: string;
  workdir: string;
  origin: string;          // workspace root we forked from
  origin_kind: "git-worktree" | "git-clone" | "copy";
  branch?: string;
  setup_status: "pending" | "ok" | "failed" | "skipped";
  setup_log?: string;
  network_policy: "open" | "restricted" | "offline";
  env: Record<string, string>;
  resource_limits: { cpu_seconds?: number; memory_mb?: number };
  artifacts: string[];     // workdir-relative paths the agent flagged as artifacts
  created_at: string;
  last_used_at: string;
}

function envFile(taskId: string): string {
  return path.join(ENV_ROOT, taskId, "env.json");
}

function workdir(taskId: string): string {
  return path.join(ENV_ROOT, taskId, "checkout");
}

function logsDir(taskId: string): string {
  return path.join(ENV_ROOT, taskId, "logs");
}

function artifactsDir(taskId: string): string {
  return path.join(ENV_ROOT, taskId, "artifacts");
}

async function exec(cmd: string, args: string[], cwd: string, timeoutMs = 60_000, env: Record<string, string> = {}): Promise<{ stdout: string; stderr: string; code: number; duration_ms: number }> {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } });
    let stdout = "";
    let stderr = "";
    let stdoutBytes = 0;
    let stderrBytes = 0;
    child.stdout.on("data", (chunk) => {
      if (stdoutBytes < ENV_LOG_LIMIT_BYTES) {
        stdout += chunk.toString();
        stdoutBytes += chunk.length;
      }
    });
    child.stderr.on("data", (chunk) => {
      if (stderrBytes < ENV_LOG_LIMIT_BYTES) {
        stderr += chunk.toString();
        stderrBytes += chunk.length;
      }
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code: typeof code === "number" ? code : -1, duration_ms: Date.now() - started });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ stdout, stderr: String(error.message), code: -1, duration_ms: Date.now() - started });
    });
  });
}

async function isGitRepo(workspace: string): Promise<boolean> {
  const { code } = await exec("git", ["rev-parse", "--is-inside-work-tree"], workspace, 10_000);
  return code === 0;
}

async function currentBranch(workspace: string): Promise<string> {
  const { stdout } = await exec("git", ["rev-parse", "--abbrev-ref", "HEAD"], workspace, 10_000);
  return stdout.trim() || "HEAD";
}

async function loadEnv(taskId: string): Promise<TaskEnv | null> {
  try {
    return JSON.parse(await readFile(envFile(taskId), "utf8")) as TaskEnv;
  } catch {
    return null;
  }
}

async function saveEnv(env: TaskEnv): Promise<void> {
  await mkdir(path.dirname(envFile(env.task_id)), { recursive: true, mode: 0o700 });
  env.last_used_at = new Date().toISOString();
  await writeFile(envFile(env.task_id), JSON.stringify(env, null, 2) + "\n", { mode: 0o600 });
}

export interface CreateEnvOptions {
  task_id: string;
  workspace: string;
  branch?: string;            // create a new branch for this env
  network_policy?: TaskEnv["network_policy"];
  env?: Record<string, string>;
  setup_command?: string;
  resource_limits?: TaskEnv["resource_limits"];
}

export interface CreateEnvResult {
  env: TaskEnv;
  setup_log: string;
}

export async function createTaskEnv(options: CreateEnvOptions): Promise<CreateEnvResult> {
  await mkdir(ENV_ROOT, { recursive: true, mode: 0o700 });
  const existing = await loadEnv(options.task_id);
  if (existing) {
    return { env: existing, setup_log: existing.setup_log ?? "(env already exists; reusing)" };
  }
  const dest = workdir(options.task_id);
  await mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
  await mkdir(logsDir(options.task_id), { recursive: true, mode: 0o700 });
  await mkdir(artifactsDir(options.task_id), { recursive: true, mode: 0o700 });

  const isGit = await isGitRepo(options.workspace);
  const branchName = options.branch ?? `infrencex/task-${options.task_id.slice(0, 8)}`;
  let originKind: TaskEnv["origin_kind"];
  let setupLog: string[] = [];

  if (isGit) {
    const baseBranch = await currentBranch(options.workspace);
    const add = await exec("git", ["worktree", "add", "-b", branchName, dest, baseBranch], options.workspace, 120_000);
    setupLog.push(`$ git worktree add -b ${branchName} ${dest} ${baseBranch}\n${add.stdout}\n${add.stderr}`);
    if (add.code !== 0) {
      // Worktree might already exist or branch collide — clean attempt then plain copy.
      await rm(dest, { recursive: true, force: true });
      const copy = await exec("cp", ["-R", options.workspace + "/.", dest], path.dirname(dest), 120_000);
      setupLog.push(`$ cp -R ${options.workspace} ${dest}\n${copy.stdout}\n${copy.stderr}`);
      if (copy.code !== 0) {
        throw new Error(`taskEnv: failed to materialize workspace (worktree + copy both failed). Last stderr: ${copy.stderr || add.stderr}`);
      }
      originKind = "copy";
    } else {
      originKind = "git-worktree";
    }
  } else {
    const copy = await exec("cp", ["-R", options.workspace + "/.", dest], path.dirname(dest), 120_000);
    setupLog.push(`$ cp -R ${options.workspace} ${dest}\n${copy.stdout}\n${copy.stderr}`);
    if (copy.code !== 0) {
      throw new Error(`taskEnv: failed to copy workspace: ${copy.stderr}`);
    }
    originKind = "copy";
  }

  let setupStatus: TaskEnv["setup_status"] = "skipped";
  if (options.setup_command) {
    const run = await exec("sh", ["-lc", options.setup_command], dest, 600_000, options.env ?? {});
    setupLog.push(`$ ${options.setup_command}\n${run.stdout}\n${run.stderr}\n[exit ${run.code}, ${run.duration_ms}ms]`);
    setupStatus = run.code === 0 ? "ok" : "failed";
  }

  const env: TaskEnv = {
    task_id: options.task_id,
    workdir: dest,
    origin: options.workspace,
    origin_kind: originKind,
    branch: originKind === "git-worktree" ? branchName : undefined,
    setup_status: setupStatus,
    setup_log: setupLog.join("\n\n").slice(0, 30_000),
    network_policy: options.network_policy ?? "open",
    env: options.env ?? {},
    resource_limits: options.resource_limits ?? {},
    artifacts: [],
    created_at: new Date().toISOString(),
    last_used_at: new Date().toISOString(),
  };
  await saveEnv(env);

  // Link the env into the task record for visibility.
  const task = await loadTask(options.task_id);
  if (task) {
    task.notes.push(`[env] created ${originKind} at ${dest}${env.branch ? ` (branch ${env.branch})` : ""}, setup=${setupStatus}`);
    await saveTask(task);
  }

  return { env, setup_log: env.setup_log ?? "" };
}

export interface ExecResult {
  command: string;
  exit: number;
  duration_ms: number;
  stdout: string;
  stderr: string;
  log_path: string;
}

export async function execInTaskEnv(taskId: string, command: string, timeoutMs = 300_000, extraEnv: Record<string, string> = {}): Promise<ExecResult> {
  const env = await loadEnv(taskId);
  if (!env) throw new Error(`taskEnv: no env for task ${taskId}. Call task_env_create first.`);
  // Network policy enforcement (best-effort, no namespaces here — we
  // just clear/inject env vars proxies follow). True isolation is
  // gateway-side runner territory.
  const policyEnv: Record<string, string> = {};
  if (env.network_policy === "offline") {
    policyEnv.HTTP_PROXY = "http://127.0.0.1:1";
    policyEnv.HTTPS_PROXY = "http://127.0.0.1:1";
    policyEnv.NO_PROXY = "";
  }
  const mergedEnv = { ...env.env, ...policyEnv, ...extraEnv };
  const result = await exec("sh", ["-lc", command], env.workdir, timeoutMs, mergedEnv);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const logPath = path.join(logsDir(taskId), `${stamp}.log`);
  await writeFile(
    logPath,
    [
      `# task ${taskId}`,
      `# command: ${command}`,
      `# workdir: ${env.workdir}`,
      `# network_policy: ${env.network_policy}`,
      `# exit: ${result.code}    duration_ms: ${result.duration_ms}`,
      `---- stdout ----`,
      result.stdout,
      `---- stderr ----`,
      result.stderr,
    ].join("\n"),
    { mode: 0o600 },
  );
  env.last_used_at = new Date().toISOString();
  await saveEnv(env);
  return {
    command,
    exit: result.code,
    duration_ms: result.duration_ms,
    stdout: result.stdout,
    stderr: result.stderr,
    log_path: logPath,
  };
}

export async function destroyTaskEnv(taskId: string): Promise<{ removed: boolean; reason?: string }> {
  const env = await loadEnv(taskId);
  if (!env) return { removed: false, reason: "no env on disk" };
  if (env.origin_kind === "git-worktree") {
    const remove = await exec("git", ["worktree", "remove", "--force", env.workdir], env.origin, 60_000);
    if (remove.code !== 0) {
      // Fallback to rm; the metadata in the origin will go stale until
      // the user runs `git worktree prune`.
      await rm(path.dirname(env.workdir), { recursive: true, force: true });
      return { removed: true, reason: `worktree remove failed, used rm: ${remove.stderr.trim()}` };
    }
  }
  await rm(path.dirname(env.workdir), { recursive: true, force: true });
  return { removed: true };
}

export async function getTaskEnv(taskId: string): Promise<TaskEnv | null> {
  return loadEnv(taskId);
}

export async function recordArtifact(taskId: string, relativePath: string, contents: string | Buffer): Promise<string> {
  const env = await loadEnv(taskId);
  if (!env) throw new Error(`taskEnv: no env for task ${taskId}.`);
  const target = path.join(artifactsDir(taskId), relativePath);
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  await writeFile(target, contents, { mode: 0o600 });
  if (!env.artifacts.includes(relativePath)) {
    env.artifacts.push(relativePath);
    await saveEnv(env);
  }
  return target;
}

export async function envExists(taskId: string): Promise<boolean> {
  try {
    await stat(envFile(taskId));
    return true;
  } catch {
    return false;
  }
}
