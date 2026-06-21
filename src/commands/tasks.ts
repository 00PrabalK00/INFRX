import type { CommandModule } from "../types/index.js";
import { listTasks, loadTask, summarizeTask } from "../services/taskStore.js";

export const tasksCommand: CommandModule = {
  name: "tasks",
  description: "List durable tasks in this workspace, or show one by id (`/tasks <id>`).",
  async run(ctx) {
    const id = ctx.positional[1];
    if (id) {
      const task = await loadTask(id);
      if (!task) {
        console.log(`No task with id ${id}.`);
        return;
      }
      console.log(summarizeTask(task));
      if (task.plan?.length) {
        console.log("\nPlan:");
        task.plan.forEach((step, idx) => console.log(`  ${idx + 1}. ${step}`));
      }
      if (task.blockers.length) {
        console.log("\nBlockers:");
        task.blockers.slice(-5).forEach((blocker) => console.log(`  ! ${blocker.reason}${blocker.needs ? ` (needs ${blocker.needs})` : ""}`));
      }
      if (task.verifications.length) {
        console.log("\nVerifications:");
        task.verifications.slice(-5).forEach((entry) => {
          console.log(`  ${entry.passed ? "PASS" : "FAIL"} ${entry.kind}: ${entry.summary.slice(0, 80)}`);
        });
      }
      return;
    }
    const items = await listTasks({ workspace: ctx.config.workspace, limit: 30 });
    if (!items.length) {
      console.log("No tasks recorded in this workspace yet.");
      console.log("The agent opens tasks via the task_open tool when given real work.");
      return;
    }
    for (const task of items) {
      console.log(
        `${task.id.slice(0, 8)} · ${task.status.padEnd(11)} · risk=${task.risk.padEnd(6)} · ${task.goal.slice(0, 70)}`,
      );
    }
    console.log(`\n/tasks <id>  for details`);
  },
};
