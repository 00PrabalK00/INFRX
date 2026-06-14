import type { CommandModule } from "../types/index.js";
import { writeProjectMemory } from "../services/memory.js";

export const handoffCommand: CommandModule = {
  name: "handoff",
  description: "Record an explicit handoff packet (task + next step) into project memory.",
  usage: "infrencex handoff --task \"...\" --next-step \"...\"",
  async run(ctx) {
    const task = ctx.options.task ? String(ctx.options.task) : "";
    const nextStep = ctx.options.next_step ? String(ctx.options.next_step) : "";
    if (!task && !nextStep) throw new Error("Usage: infrencex handoff --task \"...\" --next-step \"...\"");
    const entry = await writeProjectMemory(ctx.config.workspace, { kind: "handoff", task, nextStep });
    if (ctx.session) {
      if (task) ctx.session.task = task;
      if (nextStep) ctx.session.nextStep = nextStep;
    }
    console.log(`Handoff recorded ${entry.id}`);
  },
};
