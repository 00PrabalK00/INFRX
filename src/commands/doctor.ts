import process from "node:process";
import type { CommandModule } from "../types/index.js";
import { heartbeatModel, rankAlternatives } from "../services/failover.js";

export const doctorCommand: CommandModule = {
  name: "doctor",
  aliases: ["heartbeat"],
  description: "Check gateway and current model heartbeat. Show failover candidates if offline.",
  async run(ctx) {
    console.log(`gateway: ${ctx.config.gateway}`);
    console.log(`current model: ${ctx.config.model}`);
    const heartbeat = await heartbeatModel(ctx.config, ctx.config.model);
    if (heartbeat.error) {
      console.log(`status: unreachable (${heartbeat.error.message})`);
      process.exitCode = 1;
      return;
    }
    if (!heartbeat.entry || !heartbeat.allocation) {
      console.log("status: model not allocated to this API key");
      process.exitCode = 1;
      return;
    }
    console.log(
      `status: ${heartbeat.alive ? "live" : "offline"} (${heartbeat.entry.sellers} sellers, $${heartbeat.entry.outputPrice ?? "?"} per 1M out)`,
    );
    if (!heartbeat.alive) {
      const targetPrice = heartbeat.entry.outputPrice ?? ctx.config.max_price_per_million ?? Infinity;
      const alternatives = rankAlternatives(heartbeat.allocation, ctx.config.model, targetPrice, heartbeat.entry.taskType);
      if (!alternatives.length) {
        console.log("failover: no live alternative at or below current price");
        process.exitCode = 2;
        return;
      }
      console.log("failover candidates (auto-selected on next call):");
      for (const alternative of alternatives.slice(0, 5)) {
        console.log(`  - ${alternative.id}  $${alternative.outputPrice ?? "?"}/1M out  (${alternative.sellers} sellers)`);
      }
      process.exitCode = 2;
    }
  },
};
