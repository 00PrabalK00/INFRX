import { readFile, readdir, stat } from "node:fs/promises";
import type { Dirent } from "node:fs";
import path from "node:path";
import { parseToml } from "../utils/text.js";

// Project memory + rules loader.
//
// Goes well beyond AGENTS.md. Aggregates rule sources that real
// repositories already use:
//
//   AGENTS.md / AGENTS.md.txt        — generic agent instructions
//   CLAUDE.md                        — Claude Code project rules
//   GEMINI.md                        — Gemini agent rules
//   .cursorrules                     — Cursor legacy rules
//   .cursor/rules/*.{md,mdc}         — Cursor scoped rules
//   .infrencex/rules.toml            — our own structured rules
//
// `.infrencex/rules.toml` adds first-class fields the agent honours:
//
//   forbidden_paths = ["secrets/", "infra/prod/"]
//   forbidden_commands = ["rm -rf /", "kubectl --context prod"]
//   allowed_commands = ["npm test", "cargo check"]
//   test_command = "pnpm test"
//   build_command = "pnpm build"
//   notes = "Always run pnpm typecheck before opening a PR."

export interface ProjectRules {
  prose: string;            // joined human-readable rules for the system prompt
  forbiddenPaths: string[]; // workspace-relative path prefixes the agent must not touch
  forbiddenCommands: string[];
  allowedCommands: string[];
  testCommand?: string;
  buildCommand?: string;
  sources: string[];        // file paths that contributed (workspace-relative)
}

const PROSE_FILES = ["AGENTS.md", "AGENTS.md.txt", "CLAUDE.md", "GEMINI.md", ".cursorrules"];
const MAX_PER_FILE = 30_000;

async function readIfExists(file: string): Promise<string | null> {
  try {
    const info = await stat(file);
    if (!info.isFile()) return null;
    return (await readFile(file, "utf8")).slice(0, MAX_PER_FILE);
  } catch {
    return null;
  }
}

async function readCursorRulesDir(workspace: string): Promise<Array<{ rel: string; body: string }>> {
  const dir = path.join(workspace, ".cursor", "rules");
  let entries: Dirent[];
  try {
    entries = (await readdir(dir, { withFileTypes: true })) as Dirent[];
  } catch {
    return [];
  }
  const out: Array<{ rel: string; body: string }> = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!entry.name.endsWith(".md") && !entry.name.endsWith(".mdc")) continue;
    const full = path.join(dir, entry.name);
    const body = await readIfExists(full);
    if (body) out.push({ rel: path.relative(workspace, full), body });
  }
  return out;
}

export async function loadProjectRules(workspace: string): Promise<ProjectRules> {
  const sources: string[] = [];
  const proseParts: string[] = [];

  for (const name of PROSE_FILES) {
    const body = await readIfExists(path.join(workspace, name));
    if (body) {
      sources.push(name);
      proseParts.push(`# ${name}\n${body.trim()}`);
    }
  }

  const cursorRules = await readCursorRulesDir(workspace);
  for (const entry of cursorRules) {
    sources.push(entry.rel);
    proseParts.push(`# ${entry.rel}\n${entry.body.trim()}`);
  }

  const tomlPath = path.join(workspace, ".infrencex", "rules.toml");
  const tomlBody = await readIfExists(tomlPath);
  let forbiddenPaths: string[] = [];
  let forbiddenCommands: string[] = [];
  let allowedCommands: string[] = [];
  let testCommand: string | undefined;
  let buildCommand: string | undefined;
  if (tomlBody) {
    sources.push(".infrencex/rules.toml");
    const parsed = parseToml(tomlBody);
    forbiddenPaths = splitList(parsed.forbidden_paths);
    forbiddenCommands = splitList(parsed.forbidden_commands);
    allowedCommands = splitList(parsed.allowed_commands);
    if (typeof parsed.test_command === "string") testCommand = parsed.test_command;
    if (typeof parsed.build_command === "string") buildCommand = parsed.build_command;
    if (typeof parsed.notes === "string") {
      proseParts.push(`# .infrencex/rules.toml notes\n${parsed.notes}`);
    }
    if (forbiddenPaths.length) proseParts.push(`# Forbidden paths (do not read or modify):\n${forbiddenPaths.map((p) => `  - ${p}`).join("\n")}`);
    if (forbiddenCommands.length) proseParts.push(`# Forbidden commands (refuse to run):\n${forbiddenCommands.map((c) => `  - ${c}`).join("\n")}`);
    if (testCommand) proseParts.push(`# Canonical test command: ${testCommand}`);
    if (buildCommand) proseParts.push(`# Canonical build command: ${buildCommand}`);
  }

  return {
    prose: proseParts.join("\n\n"),
    forbiddenPaths,
    forbiddenCommands,
    allowedCommands,
    testCommand,
    buildCommand,
    sources,
  };
}

// The parser stores list-shaped TOML as the raw inline-array literal
// string. Split on commas and strip quotes. Returns an empty array when
// no value or shape is unexpected.
function splitList(value: unknown): string[] {
  if (typeof value !== "string") return [];
  const inner = value.replace(/^\s*\[/, "").replace(/\]\s*$/, "");
  return inner
    .split(",")
    .map((part) => part.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);
}

// Tool-side enforcement. Returns the matching rule string if the
// candidate violates a rule, or null when clean.
export function pathViolation(rules: ProjectRules, relPath: string): string | null {
  const normalized = relPath.replace(/^\.\//, "").split(path.sep).join("/");
  for (const rule of rules.forbiddenPaths) {
    const r = rule.replace(/^\.\//, "").split(path.sep).join("/");
    if (normalized === r || normalized.startsWith(r.endsWith("/") ? r : `${r}/`)) {
      return rule;
    }
  }
  return null;
}

export function commandViolation(rules: ProjectRules, command: string): string | null {
  const lc = command.toLowerCase();
  for (const rule of rules.forbiddenCommands) {
    if (lc.includes(rule.toLowerCase())) return rule;
  }
  return null;
}
