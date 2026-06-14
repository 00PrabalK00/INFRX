import type { CommandModule } from "../types/index.js";

export const configCommand: CommandModule = {
  name: "config",
  description: "Print the effective configuration as JSON.",
  run(ctx) {
    console.log(JSON.stringify(ctx.config, null, 2));
  },
};
