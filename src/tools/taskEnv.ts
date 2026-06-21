import type { ToolModule } from "../types/index.js";
import {
  createTaskEnv,
  destroyTaskEnv,
  execInTaskEnv,
  getTaskEnv,
  recordArtifact,
} from "../services/taskEnv.js";
import { recordCommand } from "../services/taskStore.js";
import {
  detectContainerRuntime,
  execInContainer,
  startContainer,
  stopContainer,
} from "../services/containerEnv.js";

// task_env_* tools — expose the per-task sandboxed workdir to the
// agent. Pattern of use:
//   1. task_open → grab the id
//   2. task_env_create {task_id, setup_command?} → materialize a copy /
//      worktree at ~/.infrencex/envs/<id>/checkout
//   3. task_env_exec {task_id, command} → run anything inside that
//      workdir without dirtying the user's tree
//   4. task_env_artifact / task_env_show / task_env_destroy as needed

export const taskEnvCreateTool: ToolModule = {
  name: "task_env_create",
  description:
    "Materialize a sandboxed checkout for a task. Uses `git worktree add` on git repos (preferred), falls back to a copy. Optional setup_command runs once. Returns the workdir path + setup log.",
  schema: {
    type: "object",
    required: ["task_id"],
    properties: {
      task_id: { type: "string" },
      branch: { type: "string", description: "Branch name to create for git-worktree mode." },
      setup_command: { type: "string", description: "One-shot setup (e.g. `npm ci && npm run build:fast`)." },
      network_policy: { type: "string", enum: ["open", "restricted", "offline"] },
      env: { type: "object", description: "Extra env vars to inject into setup + every exec." },
    },
  },
  async run(input, ctx) {
    const result = await createTaskEnv({
      task_id: String(input.task_id),
      workspace: ctx.config.workspace,
      branch: input.branch ? String(input.branch) : undefined,
      setup_command: input.setup_command ? String(input.setup_command) : undefined,
      network_policy: (input.network_policy as any) ?? "open",
      env: input.env && typeof input.env === "object" ? Object.fromEntries(Object.entries(input.env as Record<string, unknown>).map(([k, v]) => [k, String(v)])) : undefined,
    });
    return [
      `env ready for task ${result.env.task_id}`,
      `workdir: ${result.env.workdir}`,
      `origin_kind: ${result.env.origin_kind}${result.env.branch ? ` (branch ${result.env.branch})` : ""}`,
      `network_policy: ${result.env.network_policy}`,
      `setup_status: ${result.env.setup_status}`,
      result.setup_log ? `\nsetup log:\n${result.setup_log.slice(0, 8_000)}` : "",
    ].filter(Boolean).join("\n");
  },
};

export const taskEnvExecTool: ToolModule = {
  name: "task_env_exec",
  description:
    "Run a shell command inside a task's sandboxed workdir. Output is captured to a per-run log file. Use this instead of run_command when you want isolation and per-task artifact storage.",
  schema: {
    type: "object",
    required: ["task_id", "command"],
    properties: {
      task_id: { type: "string" },
      command: { type: "string" },
      timeout_ms: { type: "integer", minimum: 1000, maximum: 600000 },
      env: { type: "object" },
    },
  },
  async run(input) {
    const timeout = Math.min(600_000, Math.max(1_000, Number(input.timeout_ms ?? 300_000)));
    const extra = input.env && typeof input.env === "object"
      ? Object.fromEntries(Object.entries(input.env as Record<string, unknown>).map(([k, v]) => [k, String(v)]))
      : {};
    const result = await execInTaskEnv(String(input.task_id), String(input.command), timeout, extra);
    await recordCommand(String(input.task_id), {
      command: result.command,
      exit: result.exit,
      duration_ms: result.duration_ms,
      truncated_output: (result.stdout + (result.stderr ? `\n[stderr]\n${result.stderr}` : "")).slice(0, 4000),
    });
    return [
      `$ ${result.command}`,
      `exit ${result.exit}  ·  ${result.duration_ms}ms  ·  log ${result.log_path}`,
      `---- stdout ----`,
      result.stdout.slice(0, 16_000),
      result.stderr ? `---- stderr ----\n${result.stderr.slice(0, 8_000)}` : "",
    ].filter(Boolean).join("\n");
  },
};

export const taskEnvShowTool: ToolModule = {
  name: "task_env_show",
  description: "Show a task's sandboxed env metadata (workdir, branch, setup status, artifacts).",
  schema: {
    type: "object",
    required: ["task_id"],
    properties: { task_id: { type: "string" } },
  },
  async run(input) {
    const env = await getTaskEnv(String(input.task_id));
    if (!env) return `No env on disk for ${input.task_id}. Call task_env_create first.`;
    return JSON.stringify(env, null, 2);
  },
};

export const taskEnvDestroyTool: ToolModule = {
  name: "task_env_destroy",
  description: "Tear down a task's sandboxed env. Uses `git worktree remove --force` when possible, otherwise rm -rf. Does not touch the user's main workspace.",
  schema: {
    type: "object",
    required: ["task_id"],
    properties: { task_id: { type: "string" } },
  },
  async run(input) {
    const result = await destroyTaskEnv(String(input.task_id));
    return result.removed
      ? `Destroyed env for ${input.task_id}${result.reason ? ` (${result.reason})` : ""}.`
      : `Nothing to destroy: ${result.reason}`;
  },
};

export const taskEnvContainerStartTool: ToolModule = {
  name: "task_env_container_start",
  description:
    "Wrap a task's sandboxed workdir inside a long-running docker/podman container for true OS-level isolation. Subsequent task_env_exec calls run inside the container. Requires docker or podman on PATH.",
  schema: {
    type: "object",
    required: ["task_id"],
    properties: {
      task_id: { type: "string" },
      image: { type: "string", description: "Container image. Default node:20-bookworm." },
      network: { type: "string", enum: ["default", "none", "host"] },
      memory_mb: { type: "integer" },
      cpus: { type: "number" },
      env: { type: "object" },
    },
  },
  async run(input) {
    const env = await getTaskEnv(String(input.task_id));
    if (!env) throw new Error(`task_env_container_start: no env for ${input.task_id}. Call task_env_create first.`);
    const extraEnv = input.env && typeof input.env === "object"
      ? Object.fromEntries(Object.entries(input.env as Record<string, unknown>).map(([k, v]) => [k, String(v)]))
      : undefined;
    const result = await startContainer(env, {
      image: input.image ? String(input.image) : undefined,
      network: (input.network as any) ?? undefined,
      memory_mb: typeof input.memory_mb === "number" ? input.memory_mb : undefined,
      cpus: typeof input.cpus === "number" ? input.cpus : undefined,
      env: extraEnv,
    });
    return `${result.ok ? "OK" : "FAIL"}  ·  runtime=${result.runtime ?? "?"}  ·  ${result.message}\ncontainer name: ${result.name}`;
  },
};

export const taskEnvContainerExecTool: ToolModule = {
  name: "task_env_container_exec",
  description: "Run a shell command inside a task's container (must call task_env_container_start first).",
  schema: {
    type: "object",
    required: ["task_id", "command"],
    properties: {
      task_id: { type: "string" },
      command: { type: "string" },
      timeout_ms: { type: "integer", minimum: 1000, maximum: 600000 },
    },
  },
  async run(input) {
    const env = await getTaskEnv(String(input.task_id));
    if (!env) throw new Error(`task_env_container_exec: no env for ${input.task_id}.`);
    const timeout = Math.min(600_000, Math.max(1_000, Number(input.timeout_ms ?? 300_000)));
    const result = await execInContainer(env, String(input.command), timeout);
    return [
      `$ ${input.command}`,
      `exit ${result.exit}  ·  ${result.duration_ms}ms (container)`,
      `---- stdout ----`,
      result.stdout.slice(0, 16_000),
      result.stderr ? `---- stderr ----\n${result.stderr.slice(0, 8_000)}` : "",
    ].filter(Boolean).join("\n");
  },
};

export const taskEnvContainerStopTool: ToolModule = {
  name: "task_env_container_stop",
  description: "Stop & remove the container backing a task env.",
  schema: { type: "object", required: ["task_id"], properties: { task_id: { type: "string" } } },
  async run(input) {
    const env = await getTaskEnv(String(input.task_id));
    if (!env) throw new Error(`task_env_container_stop: no env for ${input.task_id}.`);
    const result = await stopContainer(env);
    return `${result.ok ? "OK" : "FAIL"}: ${result.message}`;
  },
};

export const taskEnvContainerStatusTool: ToolModule = {
  name: "task_env_container_status",
  description: "Report whether docker or podman is available for container isolation.",
  schema: { type: "object", properties: {} },
  async run() {
    const status = await detectContainerRuntime();
    return JSON.stringify(status, null, 2);
  },
};

export const taskEnvArtifactTool: ToolModule = {
  name: "task_env_artifact",
  description: "Save a small artifact (log excerpt, diff, screenshot path note) into the task's env artifact store for later review.",
  schema: {
    type: "object",
    required: ["task_id", "path", "contents"],
    properties: {
      task_id: { type: "string" },
      path: { type: "string", description: "Artifact-store relative path (e.g. `final-diff.patch`)." },
      contents: { type: "string" },
    },
  },
  async run(input) {
    const stored = await recordArtifact(String(input.task_id), String(input.path), String(input.contents));
    return `Stored artifact at ${stored}.`;
  },
};
