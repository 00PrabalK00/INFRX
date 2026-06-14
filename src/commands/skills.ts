import type { CommandModule } from "../types/index.js";
import { loadSkills } from "../skills/loader.js";
import { loadPlugins } from "../plugins/loader.js";

export const skillsCommand: CommandModule = {
  name: "skills",
  description: "List skills available from ~/.infrencex/skills and <workspace>/.infrencex/skills.",
  async run(ctx) {
    const skills = await loadSkills(ctx.config.workspace);
    if (!skills.length) {
      console.log("No skills installed. Drop *.md files into ~/.infrencex/skills/ to register slash commands.");
      return;
    }
    console.log("SKILL".padEnd(28), "SOURCE");
    for (const skill of skills) {
      console.log(skill.name.padEnd(28), skill.source);
    }
  },
};

export const pluginsCommand: CommandModule = {
  name: "plugins",
  description: "List plugins loaded from ~/.infrencex/plugins/*.mjs.",
  async run() {
    const plugins = await loadPlugins();
    if (!plugins.length) {
      console.log("No plugins installed. Drop .mjs files exporting { commands, tools } into ~/.infrencex/plugins/.");
      return;
    }
    console.log("PLUGIN".padEnd(28), "COMMANDS", "TOOLS");
    for (const plugin of plugins) {
      console.log(plugin.name.padEnd(28), String(plugin.commands?.length ?? 0).padEnd(8), String(plugin.tools?.length ?? 0));
    }
  },
};
