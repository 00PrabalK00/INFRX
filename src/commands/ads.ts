import type { CommandModule } from "../types/index.js";
import { getAdCredits, getAdPreferences, setAdPreferences } from "../services/adClient.js";

// `infrencex ads enable|disable|status` per the implementation guide.
//
// State is server-side (the buyer_ad_preferences row), so toggling persists
// across CLI installs. Status also prints the buyer's promotional credit
// summary so they can see how much they've earned and applied.

export const adsCommand: CommandModule = {
  name: "ads",
  description: "Manage sponsored inference. enable | disable | status",
  usage: "ads <enable|disable|status>",
  async run(ctx) {
    const sub = ctx.positional[1];
    if (sub === "enable") {
      const prefs = await setAdPreferences(ctx.config, { enabled: true });
      console.log("Sponsored inference enabled.");
      console.log();
      console.log("You may see one sponsored message while requests are processing.");
      console.log("Your prompts and outputs are never shared with sponsors.");
      console.log("You will receive inference credits from eligible sponsored requests.");
      console.log();
      console.log(
        `Daily impression cap: ${prefs.dailyImpressionLimit} · categories: ${
          prefs.categories.length ? prefs.categories.join(", ") : "all developer"
        }`,
      );
      return;
    }
    if (sub === "disable") {
      await setAdPreferences(ctx.config, { enabled: false });
      console.log("Sponsored inference disabled.");
      return;
    }
    if (sub === "status" || !sub) {
      const [prefs, credits] = await Promise.all([
        getAdPreferences(ctx.config),
        getAdCredits(ctx.config),
      ]);
      console.log(`Sponsored inference: ${prefs.enabled ? "Enabled" : "Disabled"}`);
      console.log(`Credits earned this month: $${credits.monthEarnedUsd.toFixed(3)}`);
      console.log(`Lifetime credit earned:    $${credits.lifetimeEarnedUsd.toFixed(3)}`);
      console.log(`Credit applied so far:     $${credits.lifetimeAppliedUsd.toFixed(3)}`);
      console.log(`Available promo credit:    $${credits.availableUsd.toFixed(3)}`);
      console.log(
        `Daily cap: ${prefs.dailyImpressionLimit} · categories: ${
          prefs.categories.length ? prefs.categories.join(", ") : "all developer"
        }`,
      );
      return;
    }
    console.log("Usage: infrencex ads <enable|disable|status>");
  },
};
