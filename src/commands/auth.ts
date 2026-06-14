import process from "node:process";
import type { CommandModule } from "../types/index.js";
import { api } from "../services/api.js";
import { getApiKey, readSecret, saveApiKey, clearApiKey } from "../services/auth.js";

export const loginCommand: CommandModule = {
  name: "login",
  description: "Log in with an ix_live_ API key.",
  usage: "infrencex login --with-api-key | infrencex login status",
  async run(ctx) {
    if (ctx.positional[1] === "status") {
      const apiKey = await getApiKey();
      if (!apiKey) return console.log("Logged out.");
      try {
        const result = await api(ctx.config, "/v1/key");
        return console.log(`Logged in: ${result.data.prefix} (${result.data.name})\nGateway: ${ctx.config.gateway}`);
      } catch (error: any) {
        return console.log(`Cached key is not valid: ${error.message}`);
      }
    }
    if (!ctx.options.with_api_key && !ctx.interactive) {
      throw new Error("Use `infrencex login --with-api-key` and provide an ix_live_ key.");
    }
    const key = await readSecret("InfrenceX API key: ");
    if (!key.startsWith("ix_live_")) throw new Error("Expected an InfrenceX platform key beginning with ix_live_.");
    const previous = process.env.INFRENCEX_API_KEY;
    process.env.INFRENCEX_API_KEY = key;
    try {
      const result = await api(ctx.config, "/v1/key");
      await saveApiKey(key, ctx.config.gateway);
      console.log(`Logged in as ${result.data.name} (${result.data.prefix}).`);
    } finally {
      if (previous === undefined) delete process.env.INFRENCEX_API_KEY;
      else process.env.INFRENCEX_API_KEY = previous;
    }
  },
};

export const logoutCommand: CommandModule = {
  name: "logout",
  description: "Delete cached credentials.",
  async run() {
    await clearApiKey();
    console.log("Logged out.");
  },
};
