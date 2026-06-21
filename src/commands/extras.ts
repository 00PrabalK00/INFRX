import type { CommandModule } from "../types/index.js";
import { loadHooks } from "../services/hooks.js";
import { loadRules } from "../services/permissions.js";
import { listCheckpoints } from "../services/checkpoints.js";
import { listTasks, loadTask, summarizeTask } from "../services/taskStore.js";

export const hooksCommand: CommandModule = {
  name: "hooks",
  description: "List configured hooks (global + project).",
  async run(ctx) {
    const hooks = await loadHooks(ctx.config.workspace, true);
    if (!hooks.length) {
      console.log("No hooks configured.");
      console.log("Add ~/.infrencex/hooks.json or <workspace>/.infrencex/hooks.json with {\"hooks\": [...] }.");
      return;
    }
    for (const hook of hooks) {
      console.log(`${hook.event.padEnd(16)}  ${hook.type.padEnd(8)}  ${(hook.id ?? "").padEnd(20)}  ${hook.command ?? hook.url ?? "(prompt)"}`);
    }
  },
};

export const permissionsListCommand: CommandModule = {
  name: "permissions-list",
  description: "List permission rules (allow/deny/ask) from global + project files.",
  async run(ctx) {
    const rules = await loadRules(ctx.config.workspace, true);
    if (!rules.length) {
      console.log("No permission rules. Add ~/.infrencex/permissions.json with {\"rules\": [...]}.");
      return;
    }
    for (const rule of rules) {
      console.log(`${rule.action.padEnd(5)}  ${(rule.id ?? "").padEnd(20)}  ${JSON.stringify(rule.match)}`);
    }
  },
};

export const checkpointsCommand: CommandModule = {
  name: "checkpoints",
  description: "List recent checkpoints for the current workspace.",
  async run(ctx) {
    const items = await listCheckpoints(ctx.config.workspace);
    if (!items.length) {
      console.log("No checkpoints yet. The agent creates them via checkpoint_create before risky changes.");
      return;
    }
    for (const cp of items.slice(0, 40)) {
      console.log(`${cp.id.slice(0, 8)}  ${cp.engine.padEnd(4)}  ${cp.created_at}  ${cp.label}`);
    }
  },
};

export const recapCommand: CommandModule = {
  name: "recap",
  description: "Summarize the active task and recent activity in the current workspace.",
  async run(ctx) {
    const items = await listTasks({ workspace: ctx.config.workspace, limit: 5 });
    if (!items.length) {
      console.log("No tasks recorded yet. Ask the agent to do something and it will open a task automatically.");
      return;
    }
    const active = items.find((t) => t.status === "in_progress" || t.status === "open" || t.status === "blocked");
    const target = active ?? items[0]!;
    const task = await loadTask(target.id);
    if (!task) {
      console.log("Task metadata unreadable.");
      return;
    }
    console.log(summarizeTask(task));
    if (task.pinned_files?.length) {
      console.log(`\npinned files (${task.pinned_files.length}):`);
      for (const file of task.pinned_files) console.log(`  ${file}`);
    }
    if (task.last_summary) {
      console.log(`\nlast summary (${task.last_summary_at ?? "?"}):`);
      console.log(task.last_summary.slice(0, 1200));
    }
    if (task.verifications.length) {
      console.log("\nrecent verifications:");
      for (const entry of task.verifications.slice(-5)) {
        console.log(`  ${entry.passed ? "PASS" : "FAIL"} ${entry.kind}: ${entry.summary.slice(0, 80)}`);
      }
    }
  },
};

export const goalCommand: CommandModule = {
  name: "goal",
  description: "Set or clear a long-running goal. `/goal <text>` opens a goal task; `/goal clear` resets.",
  async run(ctx) {
    const rest = ctx.positional.slice(1).join(" ").trim();
    if (!rest) {
      console.log("Usage: /goal <text>   |   /goal clear");
      return;
    }
    const { createTask, setTaskStatus, listTasks } = await import("../services/taskStore.js");
    if (rest === "clear") {
      const open = await listTasks({ workspace: ctx.config.workspace });
      for (const entry of open) {
        if (entry.status === "in_progress" || entry.status === "open" || entry.status === "blocked") {
          await setTaskStatus(entry.id, "abandoned");
        }
      }
      console.log("Cleared all active tasks for this workspace.");
      return;
    }
    const task = await createTask({ workspace: ctx.config.workspace, goal: rest });
    await setTaskStatus(task.id, "in_progress");
    console.log(`Goal task ${task.id.slice(0, 8)} opened (risk=${task.risk}).`);
    console.log("Tell the agent the next instruction; it will use this task as the durable target.");
  },
};

export const effortCommand: CommandModule = {
  name: "effort",
  description: "Set reasoning effort level (low|medium|high|max). Stored in config.",
  async run(ctx) {
    const level = ctx.positional[1];
    if (!level) {
      console.log(`current effort: ${(ctx.config as any).effort ?? "medium"}`);
      console.log("Usage: /effort low|medium|high|max");
      return;
    }
    if (!["low", "medium", "high", "max"].includes(level)) {
      console.log("effort must be low | medium | high | max");
      return;
    }
    const { persistUserConfig } = await import("../services/config.js");
    await persistUserConfig({ effort: level } as any);
    (ctx.config as any).effort = level;
    console.log(`effort: ${level} (saved)`);
  },
};
