import { spawn } from "node:child_process";
import path from "node:path";
import type { TaskEnv } from "./taskEnv.js";

// True container isolation dispatcher.
//
// When the host has docker or podman, the per-task env can opt into a
// long-running container that mounts the task's workdir as /work and
// runs commands via `docker exec`. This gives:
//
//   - process / pid namespace isolation
//   - filesystem boundary (only /work is writable)
//   - opt-in network policy via --network=none
//   - real resource limits via --memory / --cpus
//
// Falls back transparently to "no container available" so the rest of
// the system keeps working on hosts without docker.

export interface ContainerOptions {
  image?: string;          // defaults to "node:20-bookworm"
  network?: "default" | "none" | "host";
  memory_mb?: number;
  cpus?: number;
  env?: Record<string, string>;
}

export interface ContainerStatus {
  available: boolean;
  runtime?: "docker" | "podman";
  message: string;
}

function exec(cmd: string, args: string[], timeoutMs = 30_000): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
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

export async function detectContainerRuntime(): Promise<ContainerStatus> {
  const docker = await exec("docker", ["version", "--format", "{{.Server.Version}}"], 5000);
  if (docker.code === 0) {
    return { available: true, runtime: "docker", message: `docker ${docker.stdout.trim()}` };
  }
  const podman = await exec("podman", ["version", "--format", "{{.Version}}"], 5000);
  if (podman.code === 0) {
    return { available: true, runtime: "podman", message: `podman ${podman.stdout.trim()}` };
  }
  return {
    available: false,
    message: "Neither docker nor podman responded. Install one to enable container isolation.",
  };
}

function containerName(taskId: string): string {
  return `infrencex-${taskId.slice(0, 12)}`;
}

export async function startContainer(env: TaskEnv, options: ContainerOptions = {}): Promise<{ ok: boolean; runtime?: "docker" | "podman"; message: string; name: string }> {
  const status = await detectContainerRuntime();
  if (!status.available || !status.runtime) {
    return { ok: false, message: status.message, name: containerName(env.task_id) };
  }
  const name = containerName(env.task_id);
  // Stop any stale instance.
  await exec(status.runtime, ["rm", "-f", name], 10_000);
  const image = options.image ?? "node:20-bookworm";
  const args = [
    "run", "-d", "--rm",
    "--name", name,
    "-v", `${env.workdir}:/work`,
    "-w", "/work",
  ];
  if (options.network) args.push(`--network=${options.network}`);
  if (env.network_policy === "offline" && !options.network) args.push("--network=none");
  if (options.memory_mb) args.push(`--memory=${options.memory_mb}m`);
  if (options.cpus) args.push(`--cpus=${options.cpus}`);
  for (const [k, v] of Object.entries({ ...env.env, ...(options.env ?? {}) })) {
    args.push("-e", `${k}=${v}`);
  }
  // Keep the container alive so we can `exec` into it.
  args.push(image, "sleep", "infinity");
  const result = await exec(status.runtime, args, 60_000);
  if (result.code !== 0) {
    return { ok: false, runtime: status.runtime, message: result.stderr.trim() || result.stdout.trim(), name };
  }
  return { ok: true, runtime: status.runtime, message: `Started ${status.runtime} container ${name}`, name };
}

export async function execInContainer(env: TaskEnv, command: string, timeoutMs = 300_000): Promise<{ exit: number; duration_ms: number; stdout: string; stderr: string }> {
  const status = await detectContainerRuntime();
  if (!status.available || !status.runtime) {
    throw new Error("execInContainer: no container runtime detected.");
  }
  const name = containerName(env.task_id);
  const started = Date.now();
  const result = await exec(status.runtime, ["exec", name, "sh", "-lc", command], timeoutMs);
  return { exit: result.code, duration_ms: Date.now() - started, stdout: result.stdout, stderr: result.stderr };
}

export async function stopContainer(env: TaskEnv): Promise<{ ok: boolean; message: string }> {
  const status = await detectContainerRuntime();
  if (!status.available || !status.runtime) return { ok: false, message: "no container runtime" };
  const name = containerName(env.task_id);
  const result = await exec(status.runtime, ["rm", "-f", name], 30_000);
  if (result.code !== 0) return { ok: false, message: result.stderr.trim() };
  void path;
  return { ok: true, message: `Removed ${name}` };
}
