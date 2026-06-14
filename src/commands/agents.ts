import type { CommandModule } from "../types/index.js";
import { cancelSubagent, getSubagent, listSubagents, spawnSubagent, waitSubagent } from "../agents/subagent.js";

export const agentsCommand: CommandModule = {
  name: "agents",
  description: "List, spawn, wait on, or cancel parallel subagents.",
  usage: "infrencex agents [list|spawn <task>|wait <id>|get <id>|cancel <id>]",
  async run(ctx) {
    const sub = ctx.positional[1] ?? "list";

    if (sub === "list") {
      const items = listSubagents();
      if (!items.length) {
        console.log("No subagents have been spawned in this process.");
        return;
      }
      console.log("AGENT ID".padEnd(38), "STATUS".padEnd(10), "MODEL".padEnd(24), "TASK");
      for (const item of items) {
        console.log(item.id.padEnd(38), item.status.padEnd(10), item.model.padEnd(24), item.task.slice(0, 60));
      }
      return;
    }

    if (sub === "spawn") {
      const task = ctx.positional.slice(2).join(" ").trim();
      if (!task) throw new Error("Usage: infrencex agents spawn \"<task>\"");
      const readOnly = !ctx.options.write;
      const id = await spawnSubagent(ctx.config, { task, readOnly });
      console.log(`Spawned subagent ${id} (${readOnly ? "read-only" : "write"} mode).`);
      console.log(`Wait with: infrencex agents wait ${id}`);
      return;
    }

    if (sub === "wait") {
      const id = ctx.positional[2];
      if (!id) throw new Error("Usage: infrencex agents wait <id>");
      const record = await waitSubagent(id);
      console.log(`status: ${record.status}`);
      if (record.result) console.log(`\n${record.result}`);
      if (record.error) console.log(`\nerror: ${record.error}`);
      return;
    }

    if (sub === "get") {
      const id = ctx.positional[2];
      if (!id) throw new Error("Usage: infrencex agents get <id>");
      const record = getSubagent(id);
      if (!record) {
        console.log(`Unknown agent: ${id}`);
        return;
      }
      console.log(JSON.stringify({
        id: record.id, status: record.status, task: record.task, model: record.model,
        createdAt: record.createdAt, finishedAt: record.finishedAt,
        result: record.result, error: record.error,
      }, null, 2));
      return;
    }

    if (sub === "cancel") {
      const id = ctx.positional[2];
      if (!id) throw new Error("Usage: infrencex agents cancel <id>");
      const ok = cancelSubagent(id);
      console.log(ok ? `Cancelled ${id}.` : `Agent ${id} is not running.`);
      return;
    }

    throw new Error("Usage: infrencex agents <list|spawn|wait|get|cancel>");
  },
};
