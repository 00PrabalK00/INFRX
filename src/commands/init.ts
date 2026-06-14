import React from "react";
import { render } from "ink";
import type { CommandModule } from "../types/index.js";
import { InitWizard } from "../screens/InitWizard.js";

export const initCommand: CommandModule = {
  name: "init",
  description: "Run the first-time setup wizard (gateway, API key, default model).",
  async run() {
    const { waitUntilExit } = render(React.createElement(InitWizard, { onFinished: () => undefined }));
    await waitUntilExit();
  },
};

export const themeCommand: CommandModule = {
  name: "theme",
  description: "Switch the CLI color theme (dark, light, contrast).",
  async run(ctx) {
    const { setTheme, THEMES } = await import("../outputStyles/themes.js");
    const name = ctx.positional[1];
    if (!name) {
      console.log("Available themes:");
      for (const theme of Object.values(THEMES)) console.log(`  - ${theme.name}`);
      return;
    }
    const next = setTheme(name);
    console.log(`Theme set to ${next.name}.`);
  },
};
