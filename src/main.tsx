import process from "node:process";
import React from "react";
import { render } from "ink";
import { parseArguments } from "./utils/args.js";
import { loadConfig } from "./services/config.js";
import { ensureHome } from "./services/storage.js";
import { findCommand } from "./commands/registry.js";
import { helpCommand } from "./commands/help.js";
import { createSession, loadSession, saveSession } from "./services/session.js";
import { runAgent } from "./state/agent.js";
import { toolNames } from "./tools/registry.js";
import { App } from "./components/App.js";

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

  // CLI subcommand path: dispatch directly when arg is a known command name.
  if (head && findCommand(head)) {
    const command = findCommand(head)!;
    const config = await loadConfig(options);
    await command.run({ config, positional, options });
    return;
  }

  // Otherwise launch interactive session with the args treated as initial prompt.
  return startInteractive(positional.join(" "), options);
}

main().catch((error: any) => {
  process.stderr.write(`Error: ${error.message}\n`);
  process.exit(1);
});
