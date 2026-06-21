import process from "node:process";
import React from "react";
import { render } from "ink";
import { parseArguments } from "./utils/args.js";
import { loadConfig } from "./services/config.js";
import { ensureHome } from "./services/storage.js";
import { findCommand, registerCommand } from "./commands/registry.js";
import { helpCommand } from "./commands/help.js";
import { createSession, loadSession, saveSession } from "./services/session.js";
import { runAgent } from "./state/agent.js";
import { registerTool, toolNames } from "./tools/registry.js";
import { App } from "./components/App.js";
import { loadSkills, skillsToCommands } from "./skills/loader.js";
import { loadPlugins } from "./plugins/loader.js";
import { bootstrapSkills } from "./services/skillsBootstrap.js";
import { loadAllClaudeStylePlugins } from "./services/claudePlugins.js";
import type { SkillFile } from "./skills/loader.js";
import { configureTelemetry, emit as emitTelemetry } from "./services/telemetry.js";

async function bootstrapExtensions(workspace: string): Promise<void> {
  // Ensure default skill library (caveman/graphify/gitnexus + Karpathy
  // pack) is staged before we enumerate skills, so the agent has them
  // available without the user copying anything in by hand. Best-effort:
  // the bootstrap swallows network errors so offline boots keep working.
  await bootstrapSkills({ offline: process.env.INFRENCEX_OFFLINE === "1" }).catch(() => undefined);
  const [skills, plugins, claudePlugins] = await Promise.all([
    loadSkills(workspace),
    loadPlugins(),
    loadAllClaudeStylePlugins(workspace).catch(() => []),
  ]);
  // Skills first (allow Claude-style plugin skills to shadow / extend).
  const skillsByName = new Map<string, SkillFile>();
  for (const skill of skills) skillsByName.set(skill.name, skill);
  for (const plugin of claudePlugins) {
    for (const skill of plugin.skills) {
      skillsByName.set(skill.name, { name: skill.name, description: skill.description, body: skill.body, source: skill.source });
    }
  }
  for (const command of skillsToCommands([...skillsByName.values()])) registerCommand(command);
  // Plugin-provided commands + tools (esm plugins).
  for (const plugin of plugins) {
    for (const command of plugin.commands ?? []) registerCommand(command);
    for (const tool of plugin.tools ?? []) registerTool(tool);
  }
  // Claude-format plugin commands (markdown prompts injected as user msgs).
  for (const plugin of claudePlugins) {
    for (const command of plugin.commands) registerCommand(command);
  }
}

async function execNonInteractive(prompt: string, options: Record<string, string | boolean>): Promise<void> {
  if (!prompt) throw new Error('Usage: infrencex exec "<task>"');
  const config = await loadConfig(options);
  const session = await createSession(config, toolNames());
  await saveSession(session);
  await runAgent(session, prompt, config, {
    interactive: false,
    emit: (event) => {
      if (event.type === "assistant") process.stdout.write(`${event.text}\n`);
      else process.stderr.write(`[${event.type}] ${event.text}\n`);
    },
  });
}

async function startInteractive(initialPrompt: string, options: Record<string, string | boolean>, resume?: string): Promise<void> {
  const config = await loadConfig(options);
  const session = resume
    ? await loadSession(resume === "--last" ? "--last" : resume, config.workspace)
    : await createSession(config, toolNames());
  if (resume) config.model = (options.model ? String(options.model) : session.model) ?? config.model;
  if (!resume) await saveSession(session);
  const { waitUntilExit } = render(<App config={config} initialSession={session} initialPrompt={initialPrompt || undefined} />);
  await waitUntilExit();
}

async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  await ensureHome();
  configureTelemetry({});
  emitTelemetry({ kind: "session.start" });
  const { positional, options } = parseArguments(argv);
  const head = positional[0] ?? "";

  if (options.help || options["-h"] || head === "help" || head === "--help" || head === "-h") {
    helpCommand.run({ config: {} as any, positional, options });
    return;
  }
  if (options.version || head === "version" || head === "--version" || head === "-v") {
    console.log(require("../package.json").version ?? "0.3.0");
    return;
  }

  if (head === "exec") {
    return execNonInteractive(positional.slice(1).join(" "), options);
  }

  if (head === "resume") {
    return startInteractive("", options, (options.last ? "--last" : positional[1]) as string);
  }

  // Load workspace-aware extensions before dispatch so plugin commands resolve.
  const earlyConfig = await loadConfig(options);
  await bootstrapExtensions(earlyConfig.workspace);

  // CLI subcommand path: dispatch directly when arg is a known command name.
  if (head && findCommand(head)) {
    const command = findCommand(head)!;
    await command.run({ config: earlyConfig, positional, options });
    return;
  }

  // Otherwise launch interactive session with the args treated as initial prompt.
  return startInteractive(positional.join(" "), options);
}

main().catch((error: any) => {
  process.stderr.write(`Error: ${error.message}\n`);
  process.exit(1);
});
