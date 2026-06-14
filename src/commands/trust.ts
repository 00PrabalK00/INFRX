import { writeFile } from "node:fs/promises";
import type { CommandModule } from "../types/index.js";
import { ensureHome, readJson } from "../services/storage.js";
import { TRUST_FILE } from "../utils/paths.js";

export const trustCommand: CommandModule = {
  name: "trust",
  description: "Trust the current workspace so .infrencex/config.toml and AGENTS.md are loaded.",
  async run(ctx) {
    await ensureHome();
    const trusted = await readJson<string[]>(TRUST_FILE, []);
    if (!trusted.includes(ctx.config.workspace)) trusted.push(ctx.config.workspace);
    await writeFile(TRUST_FILE, `${JSON.stringify(trusted, null, 2)}\n`, { mode: 0o600 });
    ctx.config.project_trusted = true;
    console.log(`Trusted project config in ${ctx.config.workspace}.`);
  },
};
