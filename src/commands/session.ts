import type { CommandModule, Session } from "../types/index.js";
import { compactMessagesForHandoff } from "../services/memory.js";

function printStatus(session: Session | undefined, config: { workspace: string; model: string; sandbox_mode: string; approval_policy: string; project_trusted: boolean }): void {
  const total = (session?.receipts ?? []).reduce((sum, item) => sum + Number(item.cost_usd ?? 0), 0);
  console.log(`Session: ${session?.id ?? "(none)"}`);
  console.log(`Workspace: ${config.workspace}`);
  console.log(`Model: ${config.model}`);
  console.log(`Sandbox: ${config.sandbox_mode}`);
  console.log(`Approval: ${config.approval_policy}`);
  console.log(`Project trust: ${config.project_trusted ? "trusted" : "untrusted"}`);
  console.log(`Receipts: ${session?.receipts.length ?? 0} ($${total.toFixed(6)})`);
}

export const statusCommand: CommandModule = {
  name: "status",
  description: "Show current session, workspace, model, sandbox, and spend.",
  run(ctx) {
    printStatus(ctx.session, ctx.config);
  },
};

export const permissionsCommand: CommandModule = {
  name: "permissions",
  description: "Edit sandbox / approval policy (interactive picker).",
  interactiveOnly: true,
  run() {
    // App intercepts this in handleSlash to open the picker.
  },
};

export const resumeCommand: CommandModule = {
  name: "resume",
  description: "Resume a past session (interactive picker, or pass an id).",
  interactiveOnly: true,
  run() {
    // App intercepts this in handleSlash.
  },
};

export const costCommand: CommandModule = {
  name: "cost",
  description: "Print total cost for the active session.",
  run(ctx) {
    printStatus(ctx.session, ctx.config);
  },
};

export const clearCommand: CommandModule = {
  name: "clear",
  description: "Start a fresh session in the current workspace (interactive only).",
  interactiveOnly: true,
  run() {
    // App handles session reset; this is a marker.
  },
};

export const exitCommand: CommandModule = {
  name: "exit",
  aliases: ["quit"],
  description: "Leave the interactive session.",
  interactiveOnly: true,
  run() {
    // App handles exit; marker.
  },
};

export const compactCommand: CommandModule = {
  name: "compact",
  description: "Compact the current conversation into a summary message (interactive only).",
  interactiveOnly: true,
  run(ctx) {
    if (!ctx.session) {
      console.log("No active session.");
      return;
    }
    const summary = compactMessagesForHandoff(ctx.session.messages);
    const systemMessages = ctx.session.messages.filter((message) => message.role === "system");
    ctx.session.messages = [
      ...systemMessages,
      { role: "system", content: `[compacted earlier conversation]\n${summary}` },
    ];
    console.log(`Compacted ${ctx.session.messages.length} messages into a summary.`);
  },
};
