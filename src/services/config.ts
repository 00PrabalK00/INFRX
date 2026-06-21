import path from "node:path";
import { realpath } from "node:fs/promises";
import process from "node:process";
import { CONFIG_FILE, TRUST_FILE } from "../utils/paths.js";
import { readJson, readToml, writeToml } from "./storage.js";
import type { Config } from "../types/index.js";

export const DEFAULT_CONFIG: Omit<Config, "workspace" | "project_trusted"> = {
  gateway: "https://infrencex.com",
  model: "kimi-k2.6:cloud",
  max_price_per_million: 5,
  max_tokens: 4096,
  tool_protocol: "text",
  sandbox_mode: "workspace-write",
  approval_policy: "on-request",
  command_timeout_ms: 120_000,
};

async function isTrusted(workspace: string): Promise<boolean> {
  const trusted = await readJson<string[]>(TRUST_FILE, []);
  return trusted.includes(workspace);
}

function validateConfig(config: Config): void {
  if (!["read-only", "workspace-write", "danger-full-access"].includes(config.sandbox_mode)) {
    throw new Error("sandbox_mode must be read-only, workspace-write, or danger-full-access.");
  }
  if (!["untrusted", "on-request", "never"].includes(config.approval_policy)) {
    throw new Error("approval_policy must be untrusted, on-request, or never.");
  }
  if (!["text", "native"].includes(config.tool_protocol)) {
    throw new Error("tool_protocol must be text or native.");
  }
  if (!Number.isFinite(Number(config.max_price_per_million)) || Number(config.max_price_per_million) < 0) {
    throw new Error("max_price_per_million must be a non-negative number.");
  }
  if (!Number.isInteger(Number(config.max_tokens)) || Number(config.max_tokens) < 1 || Number(config.max_tokens) > 32_000) {
    throw new Error("max_tokens must be an integer between 1 and 32000.");
  }
  new URL(config.gateway);
}

export async function loadConfig(options: Record<string, string | boolean> = {}): Promise<Config> {
  const requestedCwd = options.cwd ? path.resolve(String(options.cwd)) : process.cwd();
  const workspace = await realpath(requestedCwd);
  const projectTrusted = await isTrusted(workspace);
  const userConfig = await readToml(CONFIG_FILE);
  const projectConfig = projectTrusted ? await readToml(path.join(workspace, ".infrencex", "config.toml")) : {};
  const config: Config = {
    ...DEFAULT_CONFIG,
    ...(userConfig as Partial<Config>),
    ...(projectConfig as Partial<Config>),
    ...(process.env.INFRENCEX_GATEWAY ? { gateway: process.env.INFRENCEX_GATEWAY } : {}),
    ...(options.gateway ? { gateway: String(options.gateway) } : {}),
    ...(options.model ? { model: String(options.model) } : {}),
    ...(options.sandbox ? { sandbox_mode: String(options.sandbox) as Config["sandbox_mode"] } : {}),
    ...(options.ask_for_approval ? { approval_policy: String(options.ask_for_approval) as Config["approval_policy"] } : {}),
    ...(options.max_price ? { max_price_per_million: Number(options.max_price) } : {}),
    ...(options.max_tokens ? { max_tokens: Number(options.max_tokens) } : {}),
    ...(options.no_failover ? { failover: false } : {}),
    workspace,
    project_trusted: projectTrusted,
  };
  validateConfig(config);
  return config;
}

// Merge `updates` into the user-level config file. Preserves existing
// keys (project config, env, and CLI flags still win at load time, but
// this is the level the user can edit). Used by interactive pickers
// (e.g. /permissions, /model) so the choice survives restart.
export async function persistUserConfig(updates: Partial<Config>): Promise<void> {
  const current = await readToml(CONFIG_FILE);
  const merged: Record<string, string | number | boolean> = { ...current };
  for (const [key, value] of Object.entries(updates)) {
    if (value === undefined) continue;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      merged[key] = value;
    }
  }
  await writeToml(CONFIG_FILE, merged);
}
