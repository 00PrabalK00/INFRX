import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, writeFile, appendFile, stat } from "node:fs/promises";
import path from "node:path";
import { AUDIT_FILE, HOME_DIR, TASK_DIR } from "../utils/paths.js";

// Durable task store — one JSON file per task lives under ~/.infrencex/tasks/.
// The agent loop tracks the user's goal, files it inspected, files it
// changed, commands it ran, errors it saw, approvals granted, tests
// executed and remaining blockers. This is the persistent backbone the
// goal spec asks for: "a durable task state store … so the agent does
// not lose direction."

export type TaskRisk = "low" | "medium" | "high";
export type TaskStatus = "open" | "in_progress" | "blocked" | "verified" | "completed" | "abandoned";

export interface CommandRecord {
  at: string;
  command: string;
  exit?: number;
  duration_ms?: number;
  truncated_output?: string;
  approved?: boolean;
}

export interface FileChange {
  at: string;
  path: string;
  kind: "read" | "write" | "patch" | "delete";
  bytes?: number;
}

export interface VerificationRecord {
  at: string;
  kind: "typecheck" | "test" | "lint" | "build" | "smoke";
  passed: boolean;
  summary: string;
}

export interface TaskBlocker {
  at: string;
  reason: string;
  needs?: string;
}

export interface AuditEntry {
  at: string;
  task_id: string;
  actor: string; // session id or "system"
  action: string;
  data?: Record<string, unknown>;
}

export interface Task {
  id: string;
  created_at: string;
  updated_at: string;
  workspace: string;
  goal: string;
  status: TaskStatus;
  risk: TaskRisk;
  session_id?: string;
  plan?: string[];
  inspected_files: FileChange[];
  changed_files: FileChange[];
  commands: CommandRecord[];
  verifications: VerificationRecord[];
  blockers: TaskBlocker[];
  approvals: Array<{ at: string; action: string; reason?: string }>;
  notes: string[];
  // Files the agent has flagged as critical for this task. Compactions
  // preserve them verbatim and the next turn re-reads them so context
  // doesn't drift after summarization. Capped at 12.
  pinned_files?: string[];
  // The most recent context compaction summary the agent produced.
  // Stored so a resumed session can rehydrate quickly.
  last_summary?: string;
  last_summary_at?: string;
}

export async function ensureTaskDir(): Promise<void> {
  await mkdir(HOME_DIR, { recursive: true, mode: 0o700 });
  await mkdir(TASK_DIR, { recursive: true, mode: 0o700 });
}

export function classifyRisk(goal: string): TaskRisk {
  const lc = goal.toLowerCase();
  if (/\b(prod|production|delete|drop|migrate|secret|credential|password|deploy|push|merge to main)\b/.test(lc)) return "high";
  if (/\b(refactor|rename|move|reorganize|api change|schema|test)\b/.test(lc)) return "medium";
  return "low";
}

export async function createTask(input: { workspace: string; goal: string; session_id?: string; plan?: string[] }): Promise<Task> {
  await ensureTaskDir();
  const now = new Date().toISOString();
  const task: Task = {
    id: randomUUID(),
    created_at: now,
    updated_at: now,
    workspace: input.workspace,
    goal: input.goal,
    status: "open",
    risk: classifyRisk(input.goal),
    session_id: input.session_id,
    plan: input.plan,
    inspected_files: [],
    changed_files: [],
    commands: [],
    verifications: [],
    blockers: [],
    approvals: [],
    notes: [],
    pinned_files: [],
  };
  await saveTask(task);
  await audit({ task_id: task.id, actor: input.session_id ?? "system", action: "task.created", data: { goal: input.goal, risk: task.risk } });
  try {
    const { dispatch } = await import("./hooks.js");
    await dispatch({
      event: "task_created",
      workspace: input.workspace,
      session_id: input.session_id,
      task_id: task.id,
      meta: { goal: input.goal, risk: task.risk },
    });
  } catch {
    /* swallow */
  }
  return task;
}

function taskFile(id: string): string {
  return path.join(TASK_DIR, `${id}.json`);
}

export async function saveTask(task: Task): Promise<void> {
  await ensureTaskDir();
  task.updated_at = new Date().toISOString();
  await writeFile(taskFile(task.id), JSON.stringify(task, null, 2) + "\n", { mode: 0o600 });
}

export async function loadTask(id: string): Promise<Task | null> {
  try {
    const raw = await readFile(taskFile(id), "utf8");
    return JSON.parse(raw) as Task;
  } catch {
    return null;
  }
}

export interface TaskListEntry {
  id: string;
  goal: string;
  status: TaskStatus;
  risk: TaskRisk;
  workspace: string;
  updated_at: string;
}

export async function listTasks(filter: { workspace?: string; status?: TaskStatus; limit?: number } = {}): Promise<TaskListEntry[]> {
  await ensureTaskDir();
  let entries;
  try {
    entries = await readdir(TASK_DIR, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: TaskListEntry[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    try {
      const raw = await readFile(path.join(TASK_DIR, entry.name), "utf8");
      const task = JSON.parse(raw) as Task;
      if (filter.workspace && task.workspace !== filter.workspace) continue;
      if (filter.status && task.status !== filter.status) continue;
      out.push({
        id: task.id,
        goal: task.goal,
        status: task.status,
        risk: task.risk,
        workspace: task.workspace,
        updated_at: task.updated_at,
      });
    } catch {
      // skip corrupt
    }
  }
  out.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  return filter.limit ? out.slice(0, filter.limit) : out;
}

export async function recordFileInspection(taskId: string, change: Omit<FileChange, "at">): Promise<void> {
  const task = await loadTask(taskId);
  if (!task) return;
  task.inspected_files.push({ at: new Date().toISOString(), ...change });
  // Keep tail bounded — long sessions blow up otherwise.
  if (task.inspected_files.length > 500) task.inspected_files = task.inspected_files.slice(-500);
  await saveTask(task);
}

export async function recordFileChange(taskId: string, change: Omit<FileChange, "at">): Promise<void> {
  const task = await loadTask(taskId);
  if (!task) return;
  task.changed_files.push({ at: new Date().toISOString(), ...change });
  await saveTask(task);
  await audit({ task_id: taskId, actor: task.session_id ?? "agent", action: "file.changed", data: { ...change } });
}

export async function recordCommand(taskId: string, record: Omit<CommandRecord, "at">): Promise<void> {
  const task = await loadTask(taskId);
  if (!task) return;
  task.commands.push({ at: new Date().toISOString(), ...record });
  if (task.commands.length > 200) task.commands = task.commands.slice(-200);
  await saveTask(task);
  await audit({ task_id: taskId, actor: task.session_id ?? "agent", action: "command.run", data: { command: record.command, exit: record.exit } });
}

export async function recordVerification(taskId: string, record: Omit<VerificationRecord, "at">): Promise<void> {
  const task = await loadTask(taskId);
  if (!task) return;
  task.verifications.push({ at: new Date().toISOString(), ...record });
  if (record.passed) {
    // Auto-bump task to verified once we have at least one passing test or build.
    if (task.status === "in_progress" && (record.kind === "test" || record.kind === "build")) {
      task.status = "verified";
    }
  }
  await saveTask(task);
  await audit({ task_id: taskId, actor: task.session_id ?? "agent", action: "verification.recorded", data: { kind: record.kind, passed: record.passed } });
}

export async function recordBlocker(taskId: string, blocker: Omit<TaskBlocker, "at">): Promise<void> {
  const task = await loadTask(taskId);
  if (!task) return;
  task.blockers.push({ at: new Date().toISOString(), ...blocker });
  task.status = "blocked";
  await saveTask(task);
  await audit({ task_id: taskId, actor: task.session_id ?? "agent", action: "task.blocked", data: { reason: blocker.reason } });
}

export async function recordApproval(taskId: string, action: string, reason?: string): Promise<void> {
  const task = await loadTask(taskId);
  if (!task) return;
  task.approvals.push({ at: new Date().toISOString(), action, reason });
  await saveTask(task);
  await audit({ task_id: taskId, actor: task.session_id ?? "user", action: "approval.granted", data: { what: action, reason } });
}

export async function setTaskStatus(taskId: string, status: TaskStatus): Promise<void> {
  const task = await loadTask(taskId);
  if (!task) return;
  task.status = status;
  await saveTask(task);
  await audit({ task_id: taskId, actor: task.session_id ?? "agent", action: "status.changed", data: { status } });
}

export async function pinFile(taskId: string, file: string): Promise<void> {
  const task = await loadTask(taskId);
  if (!task) return;
  if (!task.pinned_files) task.pinned_files = [];
  if (task.pinned_files.includes(file)) return;
  task.pinned_files.push(file);
  if (task.pinned_files.length > 12) task.pinned_files = task.pinned_files.slice(-12);
  await saveTask(task);
}

export async function unpinFile(taskId: string, file: string): Promise<void> {
  const task = await loadTask(taskId);
  if (!task || !task.pinned_files) return;
  task.pinned_files = task.pinned_files.filter((entry) => entry !== file);
  await saveTask(task);
}

export async function setLastSummary(taskId: string, summary: string): Promise<void> {
  const task = await loadTask(taskId);
  if (!task) return;
  task.last_summary = summary;
  task.last_summary_at = new Date().toISOString();
  await saveTask(task);
}

export async function appendNote(taskId: string, note: string): Promise<void> {
  const task = await loadTask(taskId);
  if (!task) return;
  task.notes.push(`[${new Date().toISOString()}] ${note}`);
  if (task.notes.length > 200) task.notes = task.notes.slice(-200);
  await saveTask(task);
}

export async function audit(entry: Omit<AuditEntry, "at">): Promise<void> {
  await ensureTaskDir();
  const line = JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n";
  try {
    await appendFile(AUDIT_FILE, line, { mode: 0o600 });
  } catch {
    // best-effort — never block the agent because the audit log failed
  }
}

export async function auditSize(): Promise<number> {
  try {
    const info = await stat(AUDIT_FILE);
    return info.size;
  } catch {
    return 0;
  }
}

export function summarizeTask(task: Task): string {
  const verified = task.verifications.filter((entry) => entry.passed).length;
  const failed = task.verifications.length - verified;
  return [
    `${task.id} · ${task.status} · risk=${task.risk}`,
    `goal: ${task.goal}`,
    `files inspected: ${task.inspected_files.length}  changed: ${task.changed_files.length}`,
    `commands: ${task.commands.length}  verifications: ${verified} passed / ${failed} failed`,
    `blockers: ${task.blockers.length}  approvals: ${task.approvals.length}`,
    `updated: ${task.updated_at}`,
  ].join("\n");
}
