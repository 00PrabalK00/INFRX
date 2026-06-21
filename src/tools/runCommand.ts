import type { ToolModule } from "../types/index.js";
import { commandLooksDangerous, commandNeedsEscalation, sandboxedCommand } from "../services/sandbox.js";
import { commandViolation, loadProjectRules } from "../services/projectRules.js";

async function askApproval(ctx: { rl?: import("node:readline/promises").Interface; interactive?: boolean }, question: string): Promise<boolean> {
  if (!ctx.interactive || !ctx.rl) return false;
  const answer = await ctx.rl.question(`${question} [y/N] `);
  return /^y(es)?$/i.test(answer.trim());
}

export const runCommandTool: ToolModule = {
  name: "run_command",
  description: "Run a shell command from the active workspace. Commands are sandboxed unless explicitly approved for escalation.",
  schema: {
    type: "object",
    required: ["command"],
    properties: { command: { type: "string" }, timeout_ms: { type: "integer", minimum: 1000, maximum: 600000 } },
  },
  async run(input, ctx) {
    const command = String(input.command ?? "").trim();
    if (!command) throw new Error("Command is empty.");
    const rules = await loadProjectRules(ctx.config.workspace).catch(() => null);
    if (rules) {
      const violation = commandViolation(rules, command);
      if (violation) throw new Error(`run_command: refused — matches forbidden_commands rule "${violation}".`);
    }
    if (process.platform === "win32") {
      const { classifyPowerShellCommand } = await import("../services/windowsSafety.js");
      const hit = classifyPowerShellCommand(command);
      if (hit) throw new Error(`run_command: refused PowerShell danger — ${hit.reason} (matches /${hit.rule}/).`);
    }
    const escalation = commandNeedsEscalation(command);
    const needsApproval = ctx.config.approval_policy === "untrusted" || escalation || commandLooksDangerous(command);
    let approved = false;
    if (needsApproval) {
      approved = await askApproval(ctx, `${escalation ? "Run outside sandbox" : "Run command"}: ${command}?`);
      if (!approved) throw new Error(ctx.config.approval_policy === "never" ? "Command requires approval, but approval policy is never." : "User denied command.");
    }
    const timeout = Math.min(600_000, Math.max(1_000, Number(input.timeout_ms ?? ctx.config.command_timeout_ms)));
    return sandboxedCommand(ctx.config, command, timeout, escalation && approved);
  },
};
