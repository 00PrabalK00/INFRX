import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Config } from "../types/index.js";
import { HOME_DIR } from "../utils/paths.js";

// Permission rule system.
//
// Beyond sandbox_mode + approval_policy (which gate writes and shell
// globally), this layer matches tool calls against named rules that
// can target:
//
//   - tool name (exact or regex)
//   - input parameter values (path glob, argv substring, regex)
//   - model id
//
// Rules can ALLOW, DENY, or ASK. The first matching rule wins; an
// implicit final ALLOW lets unmatched calls through (the sandbox layer
// is still the global backstop).
//
// Source files (merged, project wins on collision):
//   ~/.infrencex/permissions.json
//   <workspace>/.infrencex/permissions.json
//
// Example:
//   {
//     "rules": [
//       { "id": "block-rm-rf",  "match": { "tool": "run_command", "argv_includes": "rm -rf" }, "action": "deny", "reason": "destructive" },
//       { "id": "allow-tests",  "match": { "tool": "verify_test" },                            "action": "allow" },
//       { "id": "ask-push",     "match": { "tool": "git_push" },                               "action": "ask" }
//     ]
//   }

export type RuleAction = "allow" | "deny" | "ask";

export interface PermissionMatch {
  tool?: string;
  tool_pattern?: string;
  argv_includes?: string;
  path_glob?: string;
  path_pattern?: string;
  model?: string;
}

export interface PermissionRule {
  id?: string;
  match: PermissionMatch;
  action: RuleAction;
  reason?: string;
}

export interface PermissionDecision {
  decision: RuleAction;
  rule?: PermissionRule;
  reason?: string;
}

export interface PermissionContext {
  tool: string;
  input: Record<string, unknown>;
  model?: string;
}

async function readFromFile(file: string): Promise<PermissionRule[]> {
  try {
    const text = await readFile(file, "utf8");
    const parsed = JSON.parse(text);
    if (!parsed || !Array.isArray(parsed.rules)) return [];
    return parsed.rules.filter((entry: any) => entry && entry.match && entry.action);
  } catch {
    return [];
  }
}

let cache: { workspace: string; rules: PermissionRule[]; at: number } | null = null;
const CACHE_TTL_MS = 30_000;

export async function loadRules(workspace: string, force = false): Promise<PermissionRule[]> {
  const now = Date.now();
  if (!force && cache && cache.workspace === workspace && now - cache.at < CACHE_TTL_MS) {
    return cache.rules;
  }
  const [globalRules, projectRules] = await Promise.all([
    readFromFile(path.join(HOME_DIR, "permissions.json")),
    readFromFile(path.join(workspace, ".infrencex", "permissions.json")),
  ]);
  const rules = [...globalRules, ...projectRules];
  cache = { workspace, rules, at: now };
  return rules;
}

function globToRegex(glob: string): RegExp {
  // Minimal glob: * matches anything but /, ** matches any segments,
  // ? matches single char, [abc] passes through.
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "(?:.*)")
    .replace(/\*/g, "(?:[^/]*)")
    .replace(/\?/g, "(?:.)");
  return new RegExp(`^${escaped}$`);
}

function matches(rule: PermissionRule, ctx: PermissionContext): boolean {
  const m = rule.match;
  if (m.tool && ctx.tool !== m.tool) return false;
  if (m.tool_pattern && !new RegExp(m.tool_pattern).test(ctx.tool)) return false;
  if (m.argv_includes) {
    if (!JSON.stringify(ctx.input ?? {}).includes(m.argv_includes)) return false;
  }
  if (m.path_glob || m.path_pattern) {
    const target = String((ctx.input as any)?.path ?? (ctx.input as any)?.file ?? "");
    if (m.path_glob && !globToRegex(m.path_glob).test(target)) return false;
    if (m.path_pattern && !new RegExp(m.path_pattern).test(target)) return false;
  }
  if (m.model && ctx.model !== m.model) return false;
  return true;
}

export async function evaluatePermission(config: Config, ctx: PermissionContext): Promise<PermissionDecision> {
  const rules = await loadRules(config.workspace);
  for (const rule of rules) {
    if (matches(rule, { ...ctx, model: ctx.model ?? config.model })) {
      return {
        decision: rule.action,
        rule,
        reason: rule.reason ?? `matched rule ${rule.id ?? rule.match.tool ?? "(anonymous)"}`,
      };
    }
  }
  return { decision: "allow", reason: "no rule matched" };
}
