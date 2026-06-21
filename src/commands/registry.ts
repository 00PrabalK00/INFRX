import type { CommandModule } from "../types/index.js";
import { helpCommand } from "./help.js";
import { versionCommand } from "./version.js";
import { loginCommand, logoutCommand } from "./auth.js";
import { modelsCommand, modelCommand } from "./models.js";
import { chatCommand } from "./chat.js";
import { receiptsCommand } from "./receipts.js";
import { configCommand } from "./config.js";
import { doctorCommand } from "./doctor.js";
import { memoryCommand } from "./memory.js";
import { handoffCommand } from "./handoff.js";
import { trustCommand } from "./trust.js";
import { statusCommand, costCommand, clearCommand, exitCommand, compactCommand, permissionsCommand, resumeCommand } from "./session.js";
import { syncCommand } from "./sync.js";
import { agentsCommand } from "./agents.js";
import { initCommand, themeCommand } from "./init.js";
import { skillsCommand } from "./skills.js";
import { adsCommand } from "./ads.js";
import { personaCommand, planCommand } from "./persona.js";
import { tasksCommand } from "./tasks.js";
import { routeCommand } from "./route.js";
import { checkpointsCommand, effortCommand, goalCommand, hooksCommand, permissionsListCommand, recapCommand } from "./extras.js";
import { bridgeCommand, eventsCommand, pluginsCommand, scheduleCommand, sessionsCommand, usageCommand } from "./automation.js";

const BUILT_IN_COMMANDS: CommandModule[] = [
  helpCommand,
  versionCommand,
  loginCommand,
  logoutCommand,
  modelsCommand,
  modelCommand,
  chatCommand,
  receiptsCommand,
  configCommand,
  doctorCommand,
  memoryCommand,
  handoffCommand,
  trustCommand,
  statusCommand,
  permissionsCommand,
  resumeCommand,
  costCommand,
  clearCommand,
  exitCommand,
  compactCommand,
  syncCommand,
  agentsCommand,
  initCommand,
  themeCommand,
  skillsCommand,
  pluginsCommand,
  adsCommand,
  personaCommand,
  planCommand,
  tasksCommand,
  routeCommand,
  hooksCommand,
  permissionsListCommand,
  checkpointsCommand,
  recapCommand,
  goalCommand,
  effortCommand,
  sessionsCommand,
  usageCommand,
  pluginsCommand,
  scheduleCommand,
  bridgeCommand,
  eventsCommand,
];

export const COMMANDS: CommandModule[] = [...BUILT_IN_COMMANDS];

export const COMMAND_INDEX: Record<string, CommandModule> = (() => {
  const index: Record<string, CommandModule> = {};
  for (const command of BUILT_IN_COMMANDS) {
    index[command.name] = command;
    for (const alias of command.aliases ?? []) index[alias] = command;
  }
  return index;
})();

export function registerCommand(command: CommandModule): void {
  if (COMMAND_INDEX[command.name]) return;
  COMMANDS.push(command);
  COMMAND_INDEX[command.name] = command;
  for (const alias of command.aliases ?? []) COMMAND_INDEX[alias] = command;
}

export function findCommand(name: string): CommandModule | undefined {
  return COMMAND_INDEX[name];
}

export function listVisibleCommands(): CommandModule[] {
  return COMMANDS.filter((command) => !command.hidden);
}
