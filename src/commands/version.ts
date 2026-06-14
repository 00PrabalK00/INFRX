import type { CommandModule } from "../types/index.js";
import { VERSION } from "../utils/paths.js";

export const versionCommand: CommandModule = {
  name: "version",
  aliases: ["--version", "-v"],
  description: "Print CLI version.",
  run() {
    console.log(VERSION);
  },
};
