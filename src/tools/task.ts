import type { ToolModule } from "../types/index.js";
import {
  appendNote,
  createTask,
  listTasks,
  loadTask,
  pinFile,
  recordApproval,
  recordBlocker,
  recordCommand,
  recordFileChange,
  recordFileInspection,
  recordVerification,
  setLastSummary,
  setTaskStatus,
  summarizeTask,
  unpinFile,
  type TaskStatus,
} from "../services/taskStore.js";

// Task-store tools — the agent uses these to drive the durable task
// state machine that backs the goal of "the agent does not lose
// direction". A task lives across turns and sessions; the agent should
// open one for any real piece of work and update it as it inspects
// files, runs commands, hits errors and verifies fixes.

export const taskOpenTool: ToolModule = {
  name: "task_open",
  description: "Open a durable task for the current goal. Returns the task id. Use this when the user gives you a real piece of work that will span more than one tool call.",
  schema: {
    type: "object",
    required: ["goal"],
    properties: {
      goal: { type: "string", description: "One- or two-sentence description of what the user is asking for." },
      plan: { type: "array", items: { type: "string" }, description: "Optional initial step list." },
    },
  },
  async run(input, ctx) {
    const task = await createTask({
      workspace: ctx.config.workspace,
      goal: String(input.goal),
      plan: Array.isArray(input.plan) ? input.plan.map(String) : undefined,
    });
    return `Opened task ${task.id} (risk=${task.risk}).`;
  },
};

export const taskUpdateTool: ToolModule = {
  name: "task_update",
  description: "Update an open task: record a step you took, a file you inspected or changed, a command you ran, a verification you observed, an approval the user granted, or move the task status. Call after meaningful tool actions.",
  schema: {
    type: "object",
    required: ["task_id", "kind"],
    properties: {
      task_id: { type: "string" },
      kind: { type: "string", enum: ["note", "status", "inspected", "changed", "command", "verification", "blocker", "approval", "pin", "unpin", "summary"] },
      note: { type: "string" },
      status: { type: "string", enum: ["open", "in_progress", "blocked", "verified", "completed", "abandoned"] },
      path: { type: "string" },
      file_kind: { type: "string", enum: ["read", "write", "patch", "delete"] },
      bytes: { type: "integer" },
      command: { type: "string" },
      exit: { type: "integer" },
      duration_ms: { type: "integer" },
      output: { type: "string" },
      verification_kind: { type: "string", enum: ["typecheck", "test", "lint", "build", "smoke"] },
      passed: { type: "boolean" },
      summary: { type: "string" },
      reason: { type: "string" },
      needs: { type: "string" },
      approval_action: { type: "string" },
    },
  },
  async run(input) {
    const id = String(input.task_id);
    const task = await loadTask(id);
    if (!task) throw new Error(`task_update: no task with id ${id}.`);
    switch (input.kind) {
      case "note":
        if (!input.note) throw new Error("note kind requires {note}.");
        await appendNote(id, String(input.note));
        return `Note added to ${id}.`;
      case "status":
        if (!input.status) throw new Error("status kind requires {status}.");
        await setTaskStatus(id, input.status as TaskStatus);
        return `Task ${id} → ${input.status}.`;
      case "inspected":
        if (!input.path) throw new Error("inspected kind requires {path}.");
        await recordFileInspection(id, { path: String(input.path), kind: "read", bytes: Number(input.bytes ?? 0) || undefined });
        return `Recorded inspection of ${input.path}.`;
      case "changed":
        if (!input.path || !input.file_kind) throw new Error("changed kind requires {path, file_kind}.");
        await recordFileChange(id, { path: String(input.path), kind: input.file_kind as any, bytes: Number(input.bytes ?? 0) || undefined });
        return `Recorded change to ${input.path} (${input.file_kind}).`;
      case "command":
        if (!input.command) throw new Error("command kind requires {command}.");
        await recordCommand(id, {
          command: String(input.command),
          exit: typeof input.exit === "number" ? input.exit : undefined,
          duration_ms: typeof input.duration_ms === "number" ? input.duration_ms : undefined,
          truncated_output: input.output ? String(input.output).slice(0, 4000) : undefined,
        });
        return `Recorded command ${String(input.command).slice(0, 60)}.`;
      case "verification":
        if (!input.verification_kind || typeof input.passed !== "boolean") {
          throw new Error("verification kind requires {verification_kind, passed, summary}.");
        }
        await recordVerification(id, {
          kind: input.verification_kind as any,
          passed: Boolean(input.passed),
          summary: String(input.summary ?? ""),
        });
        return `Recorded ${input.verification_kind} verification (${input.passed ? "pass" : "fail"}).`;
      case "blocker":
        if (!input.reason) throw new Error("blocker kind requires {reason}.");
        await recordBlocker(id, { reason: String(input.reason), needs: input.needs ? String(input.needs) : undefined });
        return `Task ${id} blocked: ${input.reason}`;
      case "approval":
        if (!input.approval_action) throw new Error("approval kind requires {approval_action}.");
        await recordApproval(id, String(input.approval_action), input.reason ? String(input.reason) : undefined);
        return `Recorded approval for ${input.approval_action}.`;
      case "pin":
        if (!input.path) throw new Error("pin kind requires {path}.");
        await pinFile(id, String(input.path));
        return `Pinned ${input.path}. It will be re-read after compactions.`;
      case "unpin":
        if (!input.path) throw new Error("unpin kind requires {path}.");
        await unpinFile(id, String(input.path));
        return `Unpinned ${input.path}.`;
      case "summary":
        if (!input.summary) throw new Error("summary kind requires {summary}.");
        await setLastSummary(id, String(input.summary));
        return `Stored task summary (${String(input.summary).length} chars). Future resumes will rehydrate from it.`;
    }
    throw new Error(`task_update: unknown kind ${input.kind}.`);
  },
};

export const taskShowTool: ToolModule = {
  name: "task_show",
  description: "Show a summary of one task (recent activity, blockers, verifications). Use after a long pause to rehydrate context.",
  schema: {
    type: "object",
    required: ["task_id"],
    properties: { task_id: { type: "string" } },
  },
  async run(input) {
    const task = await loadTask(String(input.task_id));
    if (!task) return `No task with id ${input.task_id}.`;
    const recent = (arr: any[], pick: (item: any) => string, max = 5) =>
      arr.slice(-max).map(pick).join("\n  ") || "(none)";
    return [
      summarizeTask(task),
      task.plan?.length ? `\nplan:\n  ${task.plan.map((step, i) => `${i + 1}. ${step}`).join("\n  ")}` : "",
      `\nrecent files changed:\n  ${recent(task.changed_files, (f) => `${f.kind} ${f.path}`)}`,
      `\nrecent commands:\n  ${recent(task.commands, (c) => `${c.command.slice(0, 80)}${typeof c.exit === "number" ? ` (exit ${c.exit})` : ""}`)}`,
      `\nverifications:\n  ${recent(task.verifications, (v) => `${v.kind} ${v.passed ? "PASS" : "FAIL"}: ${v.summary.slice(0, 80)}`)}`,
      task.blockers.length ? `\nblockers:\n  ${recent(task.blockers, (b) => `${b.reason}${b.needs ? ` (needs ${b.needs})` : ""}`)}` : "",
      task.notes.length ? `\nnotes (last 5):\n  ${task.notes.slice(-5).join("\n  ")}` : "",
    ].filter(Boolean).join("\n");
  },
};

export const taskListTool: ToolModule = {
  name: "task_list",
  description: "List tasks in the current workspace. Filter by status if needed.",
  schema: {
    type: "object",
    properties: {
      status: { type: "string", enum: ["open", "in_progress", "blocked", "verified", "completed", "abandoned"] },
      limit: { type: "integer" },
    },
  },
  async run(input, ctx) {
    const items = await listTasks({
      workspace: ctx.config.workspace,
      status: input.status as TaskStatus | undefined,
      limit: input.limit ? Number(input.limit) : 25,
    });
    if (!items.length) return "No tasks recorded in this workspace yet.";
    return items
      .map((task) => `${task.id.slice(0, 8)} · ${task.status.padEnd(11)} · risk=${task.risk.padEnd(6)} · ${task.goal.slice(0, 80)}`)
      .join("\n");
  },
};
