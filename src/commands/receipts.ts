import type { CommandModule } from "../types/index.js";
import { api } from "../services/api.js";

export const receiptsCommand: CommandModule = {
  name: "receipts",
  description: "Show recent buyer receipts.",
  async run(ctx) {
    const result = await api(ctx.config, "/api/buyer/receipts");
    for (const receipt of (result.data ?? []).slice(0, 20)) {
      console.log(
        `${receipt.completedAt}  ${String(receipt.model).padEnd(30)}  $${Number(receipt.totalCostUsd).toFixed(6)}  ${receipt.latencyMs}ms`,
      );
    }
  },
};
