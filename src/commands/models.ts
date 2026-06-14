import type { CommandModule, Allocation } from "../types/index.js";
import { api } from "../services/api.js";
import { allocatedModels } from "../services/models.js";

export const modelsCommand: CommandModule = {
  name: "models",
  description: "List live market models.",
  async run(ctx) {
    const result = await api(ctx.config, "/v1/models");
    console.log("MODEL".padEnd(36), "TASK".padEnd(12), "OUT $/1M".padEnd(12), "SELLERS", "CAPACITY");
    for (const model of result.data ?? []) {
      const meta = model.infrencex ?? {};
      console.log(
        String(model.id).padEnd(36),
        String(meta.taskType ?? "unknown").padEnd(12),
        String(meta.bestOutputPrice ?? "-").padEnd(12),
        String(meta.sellersOnline ?? "-").padEnd(7),
        String(meta.totalCapacity ?? "-"),
      );
    }
  },
};

export function printAllocatedModels(allocation: Allocation, currentModel: string): void {
  console.log("ALLOCATED MODEL".padEnd(36), "STATUS".padEnd(10), "TASK".padEnd(12), "OUT $/1M".padEnd(12), "SELLERS");
  for (const model of allocation.models) {
    console.log(
      `${model.id === currentModel ? "* " : "  "}${model.id}`.padEnd(36),
      String(model.live ? "live" : "offline").padEnd(10),
      String(model.taskType).padEnd(12),
      String(model.outputPrice ?? "-").padEnd(12),
      String(model.sellers),
    );
  }
  if (!allocation.models.length) console.log("No models are allocated to this API key.");
  if (!(allocation.key.allowedModels ?? []).length) console.log("This key is unrestricted, so all live market models are available.");
  console.log(`Token budget: ${Number(allocation.key.lifetimeTokensUsed ?? 0).toLocaleString()} / ${allocation.key.lifetimeTokenLimit?.toLocaleString() ?? "unlimited"}`);
  console.log(`Lifetime spend: $${Number(allocation.key.lifetimeSpentUsd ?? 0).toFixed(6)} / ${allocation.key.lifetimeSpendLimitUsd === undefined ? "unlimited" : `$${Number(allocation.key.lifetimeSpendLimitUsd).toFixed(2)}`}`);
  console.log(`Monthly spend: $${Number(allocation.key.spentUsd ?? 0).toFixed(6)} / $${Number(allocation.key.monthlyLimitUsd ?? 0).toFixed(2)}`);
}

export const modelCommand: CommandModule = {
  name: "model",
  description: "List allocated models or switch the current model.",
  usage: "infrencex model [id]",
  async run(ctx) {
    const allocation = await allocatedModels(ctx.config);
    const id = ctx.positional[1];
    if (!id) {
      printAllocatedModels(allocation, ctx.config.model);
      return;
    }
    const match = allocation.models.find((model) => model.id === id);
    if (!match) {
      console.log(`${id} is not allocated to this API key.`);
      return;
    }
    if (!match.live) {
      console.log(`${id} is allocated but currently has no live provider capacity.`);
      return;
    }
    ctx.config.model = id;
    if (ctx.session) ctx.session.model = id;
    console.log(`Model set to ${id}.`);
  },
};
