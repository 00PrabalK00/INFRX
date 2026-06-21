import type { CommandModule } from "../types/index.js";
import { dashboard } from "../services/sessionDashboard.js";
import { readUsageBreakdown } from "../services/telemetry.js";
import { loadInstalledPlugins } from "../services/pluginRegistry.js";
import { loadAllClaudeStylePlugins } from "../services/claudePlugins.js";
import { listSchedules } from "../services/schedules.js";
import { renderPairingHint, startIdeBridge } from "../services/ideBridge.js";
import { inboxTotals } from "../services/eventChannels.js";

export const sessionsCommand: CommandModule = {
  name: "sessions",
  description: "Combined dashboard of interactive + background sessions in this workspace.",
  async run(ctx) {
    const entries = await dashboard(ctx.config.workspace);
    if (!entries.length) {
      console.log("(no sessions yet)");
      return;
    }
    for (const entry of entries) {
      console.log(
        `${entry.kind === "background" ? "bg" : "ix"}  ${entry.id.slice(0, 8)}  ${entry.status.toString().padEnd(10)}  ${entry.updated_at}  ${entry.prompt_or_label}`,
      );
    }
  },
};

export const usageCommand: CommandModule = {
  name: "usage",
  description: "Show local telemetry breakdown (tool calls, errors, totals).",
  async run() {
    const data = await readUsageBreakdown();
    console.log(`total events: ${data.total_events}`);
    console.log(`total cost:   $${data.total_cost_usd.toFixed(4)}`);
    console.log("\nby kind:");
    for (const [kind, count] of Object.entries(data.by_kind).sort((a, b) => b[1] - a[1])) {
      console.log(`  ${kind.padEnd(20)}  ${count}`);
    }
    console.log("\nby tool:");
    for (const [tool, slot] of Object.entries(data.by_tool).sort((a, b) => b[1].calls - a[1].calls).slice(0, 30)) {
      console.log(`  ${tool.padEnd(28)}  calls=${slot.calls}  errors=${slot.errors}`);
    }
  },
};

export const pluginsCommand: CommandModule = {
  name: "plugins",
  description: "List installed plugins (InfrenceX + Claude format) with counts and origin.",
  async run(ctx) {
    const [native, claude] = await Promise.all([
      loadInstalledPlugins(),
      loadAllClaudeStylePlugins(ctx.config.workspace),
    ]);
    if (!native.length && !claude.length) {
      console.log("(no plugins installed)");
      console.log("Drop a directory at ~/.claude/plugins/<name>/ or ~/.infrencex/plugins/<name>/ to enable one.");
      return;
    }
    if (native.length) {
      console.log("InfrenceX plugins:");
      for (const entry of native) {
        console.log(`  ${entry.enabled ? "●" : "○"} ${entry.manifest.name}@${entry.manifest.version}  ${entry.manifest.description ?? ""}`);
      }
    }
    if (claude.length) {
      if (native.length) console.log("");
      console.log("Claude-format plugins:");
      for (const entry of claude) {
        console.log(`  ● ${entry.name}  (${entry.origin})  cmds=${entry.commands.length} skills=${entry.skills.length} hooks=${entry.hooks.length} agents=${entry.agents.length}`);
      }
    }
  },
};

export const scheduleCommand: CommandModule = {
  name: "schedule",
  description: "List configured schedules (use `schedule_create` from the agent to add one).",
  async run() {
    const items = await listSchedules();
    if (!items.length) {
      console.log("(no schedules)");
      return;
    }
    for (const entry of items) {
      console.log(`${entry.id.slice(0, 8)}  ${entry.kind.padEnd(4)}  next=${entry.next_run ?? "-"}  ${entry.enabled ? "on " : "off"}  ${entry.label}`);
    }
  },
};

export const bridgeCommand: CommandModule = {
  name: "bridge",
  description: "Start the IDE / remote-control JSON-RPC bridge.",
  async run(ctx) {
    const server = await startIdeBridge(ctx.config, {});
    console.log(renderPairingHint(server));
    console.log("\nThe bridge is running in the current process. Ctrl+C to stop.");
    await new Promise(() => undefined);
  },
};

export const eventsCommand: CommandModule = {
  name: "events",
  description: "Show event inbox totals (github / slack / gitlab / chat / custom).",
  async run() {
    const totals = await inboxTotals();
    for (const [channel, count] of Object.entries(totals)) {
      console.log(`${channel.padEnd(8)}  ${count}`);
    }
  },
};
