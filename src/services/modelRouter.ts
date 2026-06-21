import type { Config } from "../types/index.js";

// Specialized-agent model router.
//
// Different stages of the engineering loop benefit from different
// models. Cheap fast models are great for retrieval / scratch work;
// stronger reasoning models earn their cost for planning, risky
// implementation and security review. The router maps a role to a
// model id (and back to a default) so the rest of the codebase can
// say "give me the model for the planner role" without re-reading
// config in every call site.
//
// Configured via ~/.infrencex/config.toml:
//
//   model = "kimi-k2.6:cloud"             # global default
//   model_planner   = "claude-opus-4-7"
//   model_retriever = "kimi-k2.6:cloud"
//   model_implementer = "claude-sonnet-4-6"
//   model_tester    = "claude-haiku-4-5"
//   model_reviewer  = "claude-opus-4-7"
//   model_documenter = "claude-sonnet-4-6"
//
// Anything missing falls back to `config.model`. Env vars override
// config (INFRENCEX_MODEL_PLANNER, etc).

export type AgentRole =
  | "default"
  | "planner"
  | "retriever"
  | "implementer"
  | "tester"
  | "reviewer"
  | "documenter"
  | "security";

const ROLE_ENV: Record<AgentRole, string> = {
  default:     "INFRENCEX_MODEL",
  planner:     "INFRENCEX_MODEL_PLANNER",
  retriever:   "INFRENCEX_MODEL_RETRIEVER",
  implementer: "INFRENCEX_MODEL_IMPLEMENTER",
  tester:      "INFRENCEX_MODEL_TESTER",
  reviewer:    "INFRENCEX_MODEL_REVIEWER",
  documenter:  "INFRENCEX_MODEL_DOCUMENTER",
  security:    "INFRENCEX_MODEL_SECURITY",
};

const ROLE_CONFIG_KEY: Record<AgentRole, keyof Config | string> = {
  default:     "model",
  planner:     "model_planner",
  retriever:   "model_retriever",
  implementer: "model_implementer",
  tester:      "model_tester",
  reviewer:    "model_reviewer",
  documenter:  "model_documenter",
  security:    "model_security",
};

export function modelForRole(config: Config, role: AgentRole): string {
  const envKey = ROLE_ENV[role];
  if (envKey && process.env[envKey]) return process.env[envKey]!;
  const cfgKey = ROLE_CONFIG_KEY[role];
  const raw = (config as unknown as Record<string, unknown>)[cfgKey];
  if (typeof raw === "string" && raw.trim()) return raw;
  return config.model;
}

export function listRoleAssignments(config: Config): Array<{ role: AgentRole; model: string; source: "env" | "config" | "default" }> {
  const roles: AgentRole[] = ["planner", "retriever", "implementer", "tester", "reviewer", "documenter", "security"];
  return roles.map((role) => {
    const envKey = ROLE_ENV[role];
    if (envKey && process.env[envKey]) {
      return { role, model: process.env[envKey]!, source: "env" as const };
    }
    const cfgKey = ROLE_CONFIG_KEY[role];
    const raw = (config as unknown as Record<string, unknown>)[cfgKey];
    if (typeof raw === "string" && raw.trim()) {
      return { role, model: raw, source: "config" as const };
    }
    return { role, model: config.model, source: "default" as const };
  });
}

// Helper for subagent dispatch: returns a Config copy with the role's
// model swapped into the .model field, so anything that uses
// config.model picks the routed model automatically.
export function configForRole(config: Config, role: AgentRole): Config {
  return { ...config, model: modelForRole(config, role) };
}
