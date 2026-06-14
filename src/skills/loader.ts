import { readdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { CommandModule } from "../types/index.js";

const SKILLS_DIR = path.join(os.homedir(), ".infrencex", "skills");
const PROJECT_SKILLS_RELATIVE = path.join(".infrencex", "skills");

export interface SkillFile {
  name: string;
  description: string;
  body: string;
  source: string;
}

async function readSkillFile(file: string): Promise<SkillFile | null> {
  try {
    const raw = await readFile(file, "utf8");
    const name = path.basename(file).replace(/\.(md|txt)$/i, "");
    const firstLine = raw.split(/\r?\n/, 2)[0] ?? "";
    const description = firstLine.startsWith("#") ? firstLine.replace(/^#+\s*/, "").slice(0, 120) : `Skill: ${name}`;
    return { name, description, body: raw, source: file };
  } catch {
    return null;
  }
}

async function loadDir(dir: string): Promise<SkillFile[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    const files: string[] = [];
    for (const entry of entries) {
      const target = path.join(dir, entry.name);
      if (entry.isFile() && /\.(md|txt)$/i.test(entry.name)) files.push(target);
      if (entry.isDirectory()) {
        try {
          const inner = await readdir(target);
          for (const innerName of inner) {
            if (/^skill\.(md|txt)$/i.test(innerName)) files.push(path.join(target, innerName));
          }
        } catch {
          // ignore
        }
      }
    }
    const items = await Promise.all(files.map(readSkillFile));
    return items.filter((item): item is SkillFile => Boolean(item));
  } catch (error: any) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

export async function loadSkills(workspace: string): Promise<SkillFile[]> {
  const [global, local] = await Promise.all([
    loadDir(SKILLS_DIR),
    loadDir(path.join(workspace, PROJECT_SKILLS_RELATIVE)),
  ]);
  // Local skills win on name collision.
  const map = new Map<string, SkillFile>();
  for (const skill of global) map.set(skill.name, skill);
  for (const skill of local) map.set(skill.name, skill);
  return [...map.values()];
}

export function skillsToCommands(skills: SkillFile[]): CommandModule[] {
  return skills.map((skill) => ({
    name: skill.name,
    description: skill.description,
    async run(ctx) {
      // Skills inject their body as a user message into the active session.
      if (!ctx.session) {
        console.log(`Skill ${skill.name}:\n${skill.body}`);
        return;
      }
      ctx.session.messages.push({
        role: "user",
        content: `[skill:${skill.name}]\n${skill.body}`,
      });
      console.log(`Loaded skill ${skill.name} into session context.`);
    },
  }));
}
