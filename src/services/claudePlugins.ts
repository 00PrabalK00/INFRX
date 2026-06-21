import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import type { CommandModule } from "../types/index.js";
import type { HookDef } from "./hooks.js";

// Claude Code plugin compatibility layer.
//
// Claude Code plugins are directories under ~/.claude/plugins/<name>/
// (and per-project `.claude/plugins/<name>/`) with this shape:
//
//   plugin.json or .claude-plugin/plugin.json          (manifest)
//   commands/<command>.md                              (slash commands as prompt files)
//   skills/<skill-name>/SKILL.md                       (skills w/ YAML frontmatter)
//   agents/<agent>.md                                  (subagent definitions)
//   hooks.json or hooks/<event>.json                   (hook configs)
//   themes/<theme>.json                                (themes)
//
// We treat them as first-class. Loading order: user-global Claude
// plugins → project Claude plugins → InfrenceX plugins (project wins
// on collisions). This means anything a user already installed in
// Claude Code is available here without re-installation.

export interface ClaudePlugin {
  name: string;
  dir: string;
  origin: "claude-global" | "claude-project" | "infrencex-global" | "infrencex-project";
  manifest?: any;
  commands: CommandModule[];
  skills: Array<{ name: string; description: string; body: string; source: string }>;
  hooks: HookDef[];
  agents: Array<{ name: string; description: string; body: string }>;
}

function home(): string {
  return os.homedir();
}

const SEARCH_ROOTS = (workspace: string): Array<{ dir: string; origin: ClaudePlugin["origin"] }> => [
  { dir: path.join(home(), ".claude", "plugins"),       origin: "claude-global" },
  { dir: path.join(workspace, ".claude", "plugins"),    origin: "claude-project" },
  { dir: path.join(home(), ".infrencex", "plugins"),    origin: "infrencex-global" },
  { dir: path.join(workspace, ".infrencex", "plugins"), origin: "infrencex-project" },
];

async function exists(p: string): Promise<boolean> {
  try { await stat(p); return true; } catch { return false; }
}

async function readJsonIfExists<T = any>(file: string): Promise<T | null> {
  try {
    const text = await readFile(file, "utf8");
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

async function readTextIfExists(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
}

function parseFrontmatter(body: string): { meta: Record<string, string>; rest: string } {
  if (!body.startsWith("---\n")) return { meta: {}, rest: body };
  const end = body.indexOf("\n---\n", 4);
  if (end === -1) return { meta: {}, rest: body };
  const head = body.slice(4, end);
  const rest = body.slice(end + 5);
  const meta: Record<string, string> = {};
  for (const rawLine of head.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim().replace(/^"(.*)"$/, "$1");
    meta[key] = value;
  }
  return { meta, rest };
}

async function loadCommandsDir(pluginName: string, dir: string): Promise<CommandModule[]> {
  if (!(await exists(dir))) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  const out: CommandModule[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".md")) continue;
    const file = path.join(dir, entry.name);
    const body = await readTextIfExists(file);
    if (!body) continue;
    const { meta, rest } = parseFrontmatter(body);
    const commandName = meta.name ?? entry.name.replace(/\.md$/i, "");
    const description = meta.description ?? `Command from ${pluginName}`;
    out.push({
      name: commandName,
      description,
      async run(ctx) {
        const dynamicSession = ctx.session;
        if (!dynamicSession) {
          console.log(rest);
          return;
        }
        dynamicSession.messages.push({
          role: "user",
          content: `[command:${pluginName}/${commandName}]\n${rest}`,
        });
        console.log(`Injected ${pluginName}/${commandName} into session context.`);
      },
    });
  }
  return out;
}

async function loadSkillsDir(pluginName: string, dir: string): Promise<ClaudePlugin["skills"]> {
  if (!(await exists(dir))) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  const out: ClaudePlugin["skills"] = [];
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const skillFile = path.join(dir, entry.name, "SKILL.md");
      const body = await readTextIfExists(skillFile);
      if (body) {
        const { meta, rest } = parseFrontmatter(body);
        out.push({
          name: meta.name ?? entry.name,
          description: meta.description ?? `Skill from ${pluginName}/${entry.name}`,
          body: rest,
          source: skillFile,
        });
      }
    } else if (entry.isFile() && /\.(md|mdc)$/i.test(entry.name)) {
      const file = path.join(dir, entry.name);
      const body = await readTextIfExists(file);
      if (body) {
        const { meta, rest } = parseFrontmatter(body);
        out.push({
          name: meta.name ?? entry.name.replace(/\.(md|mdc)$/i, ""),
          description: meta.description ?? `Skill from ${pluginName}`,
          body: rest,
          source: file,
        });
      }
    }
  }
  return out;
}

async function loadHooksFile(file: string): Promise<HookDef[]> {
  const parsed = await readJsonIfExists<{ hooks?: HookDef[] }>(file);
  if (Array.isArray(parsed)) return parsed as HookDef[];
  if (parsed && Array.isArray(parsed.hooks)) return parsed.hooks;
  return [];
}

async function loadHooksDir(dir: string): Promise<HookDef[]> {
  if (!(await exists(dir))) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  const all: HookDef[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const hooks = await loadHooksFile(path.join(dir, entry.name));
    all.push(...hooks);
  }
  return all;
}

async function loadAgentsDir(pluginName: string, dir: string): Promise<ClaudePlugin["agents"]> {
  if (!(await exists(dir))) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  const out: ClaudePlugin["agents"] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".md")) continue;
    const body = await readTextIfExists(path.join(dir, entry.name));
    if (!body) continue;
    const { meta, rest } = parseFrontmatter(body);
    out.push({
      name: meta.name ?? entry.name.replace(/\.md$/i, ""),
      description: meta.description ?? `Agent from ${pluginName}`,
      body: rest,
    });
  }
  return out;
}

async function loadOneClaudePlugin(dir: string, origin: ClaudePlugin["origin"], name: string): Promise<ClaudePlugin | null> {
  const claudeManifest =
    (await readJsonIfExists(path.join(dir, ".claude-plugin", "plugin.json"))) ??
    (await readJsonIfExists(path.join(dir, "plugin.json")));
  // Pure dirs w/o a manifest still load as long as they have at least
  // one commands/ or skills/ folder. That matches Claude's behavior.
  const hasCommandsDir = await exists(path.join(dir, "commands"));
  const hasSkillsDir   = await exists(path.join(dir, "skills"));
  const hasAgentsDir   = await exists(path.join(dir, "agents"));
  const hasHooks       = (await exists(path.join(dir, "hooks.json"))) || (await exists(path.join(dir, "hooks")));
  if (!claudeManifest && !hasCommandsDir && !hasSkillsDir && !hasAgentsDir && !hasHooks) return null;

  const [commands, skills, hooksTop, hooksDir, agents] = await Promise.all([
    loadCommandsDir(name, path.join(dir, "commands")),
    loadSkillsDir(name, path.join(dir, "skills")),
    loadHooksFile(path.join(dir, "hooks.json")),
    loadHooksDir(path.join(dir, "hooks")),
    loadAgentsDir(name, path.join(dir, "agents")),
  ]);

  return {
    name,
    dir,
    origin,
    manifest: claudeManifest ?? undefined,
    commands,
    skills,
    hooks: [...hooksTop, ...hooksDir],
    agents,
  };
}

export async function loadAllClaudeStylePlugins(workspace: string): Promise<ClaudePlugin[]> {
  const out: ClaudePlugin[] = [];
  const seenNames = new Set<string>();
  for (const root of SEARCH_ROOTS(workspace)) {
    let entries;
    try {
      entries = await readdir(root.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith(".")) continue;
      const dir = path.join(root.dir, entry.name);
      const flag = path.join(dir, ".disabled");
      if (await exists(flag)) continue;
      // Project entries should win when names collide; we walk in order
      // (claude-global → claude-project → infrencex-global →
      // infrencex-project) and replace earlier loads.
      const plugin = await loadOneClaudePlugin(dir, root.origin, entry.name);
      if (!plugin) continue;
      if (seenNames.has(entry.name)) {
        // Replace previous entry with later one (project beats global).
        const idx = out.findIndex((entry) => entry.name === plugin.name);
        if (idx !== -1) out[idx] = plugin;
        continue;
      }
      seenNames.add(entry.name);
      out.push(plugin);
    }
  }
  return out;
}
