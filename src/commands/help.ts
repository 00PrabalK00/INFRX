import type { CommandModule } from "../types/index.js";
import { listVisibleCommands } from "./registry.js";
import { VERSION } from "../utils/paths.js";

export const helpCommand: CommandModule = {
  name: "help",
  aliases: ["--help", "-h"],
  description: "Show this help.",
  run() {
    const lines = [
      `InfrenceX CLI v${VERSION} — local coding agent backed by the InfrenceX model market`,
      "",
      "Install:",
      "  Linux/macOS:  curl -fsSL https://infrencex.com/install.sh | sh",
      "  Windows PS:   iwr -useb https://infrencex.com/install.ps1 | iex",
      "  Manual:       curl -o infrencex https://infrencex.com/downloads/infrencex-cli.mjs",
      "",
      "Usage:",
      "  infrencex [prompt]                    Start an interactive Ink session",
      "  infrencex exec \"<task>\"             Run a task non-interactively",
      "  infrencex resume [--last|session-id]  Resume a local session",
      "",
      "Commands:",
    ];
    const width = Math.max(...listVisibleCommands().map((command) => command.name.length));
    for (const command of listVisibleCommands()) {
      lines.push(`  ${command.name.padEnd(width)}  ${command.description}`);
    }
    lines.push(
      "",
      "Agent options:",
      "  --model <id>  --cwd <path>  --sandbox <mode>  --ask-for-approval <policy>",
      "  --max-price <usd>  --max-tokens <n>  --gateway <url>  --no-failover",
      "",
      "Failover:",
      "  When the active provider drops, errors, or has 0 sellers online, the CLI",
      "  auto-selects the next live model at the same task type and at or below",
      "  the current output price, preserving the full conversation.",
      "",
      "Interactive slash commands (inside a session):",
      "  /help  /status  /cost  /model [id]  /models  /memory  /handoff",
      "  /doctor  /heartbeat  /login  /receipts  /compact  /clear  /exit",
    );
    console.log(lines.join("\n"));
  },
};
