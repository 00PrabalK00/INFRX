import type { CommandModule } from "../types/index.js";
import { chatWithFailover } from "../services/failover.js";

export const chatCommand: CommandModule = {
  name: "chat",
  description: "Send a single chat request (no agent loop).",
  usage: "infrencex chat \"<prompt>\"",
  async run(ctx) {
    const prompt = ctx.positional.slice(1).join(" ");
    if (!prompt) throw new Error('Usage: infrencex chat "<prompt>" [--model <id>]');
    const { response, model: usedModel, swapped } = await chatWithFailover(ctx.config, {
      model: ctx.config.model,
      messages: [{ role: "user", content: prompt }],
      max_tokens: ctx.config.max_tokens,
      max_price_per_million: ctx.config.max_price_per_million,
    });
    console.log(response.choices?.[0]?.message?.content ?? "");
    if (swapped) console.error(`(failed over to ${usedModel})`);
    if (response.infrencex) {
      console.error(`receipt ${response.infrencex.receipt_id} | $${Number(response.infrencex.total_cost_usd).toFixed(6)} | ${response.infrencex.latency_ms}ms`);
    }
  },
};
