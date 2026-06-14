import { rm } from "node:fs/promises";
import type { CommandModule } from "../types/index.js";
import { projectMemoryDir, readProjectMemory, writeProjectMemory } from "../services/memory.js";

export const memoryCommand: CommandModule = {
  name: "memory",
  description: "Show, write, or clear project memory (.infrencex/memory/).",
  usage: "infrencex memory [show|write <note>|clear]",
  async run(ctx) {
    const subcommand = ctx.positional[1] ?? "show";
    if (subcommand === "show" || subcommand === "list") {
      const items = await readProjectMemory(ctx.config.workspace, Number(ctx.options.limit ?? 20));
      if (!items.length) {
        console.log(`No project memory yet at ${projectMemoryDir(ctx.config.workspace)}.`);
        return;
      }
      for (const item of items) {
        const data = item.data;
        console.log(`${data.timestamp}  ${data.kind ?? "note"}`);
        if (data.task) console.log(`  task: ${data.task}`);
        if (data.nextStep) console.log(`  next: ${data.nextStep}`);
        if (data.note) console.log(`  note: ${data.note}`);
        if (data.fromModel) console.log(`  failover: ${data.fromModel} -> ${data.toModel}`);
        if (data.reason) console.log(`  reason: ${data.reason}`);
        if (data.summary) console.log(`  summary: ${String(data.summary).slice(0, 240)}`);
      }
      return;
    }
    if (subcommand === "write" || subcommand === "add") {
      const note = ctx.positional.slice(2).join(" ").trim();
      if (!note) throw new Error('Usage: infrencex memory write "<note>"');
      const entry = await writeProjectMemory(ctx.config.workspace, { kind: "note", note });
      console.log(`Saved ${entry.id}`);
      return;
    }
    if (subcommand === "clear") {
      const dir = projectMemoryDir(ctx.config.workspace);
      await rm(dir, { recursive: true, force: true });
      console.log(`Cleared ${dir}`);
      return;
    }
    throw new Error("Usage: infrencex memory <show|write|clear> [...]");
  },
};
