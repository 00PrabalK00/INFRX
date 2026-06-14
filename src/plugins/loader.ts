import { readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { CommandModule, ToolModule } from "../types/index.js";

const PLUGIN_DIR = path.join(os.homedir(), ".infrencex", "plugins");

export interface Plugin {
  name: string;
  commands?: CommandModule[];
  tools?: ToolModule[];
}

async function importPlugin(file: string): Promise<Plugin | null> {
  try {
    const moduleUrl = pathToFileURL(file).href;
    const mod = (await import(moduleUrl)) as { default?: Plugin } & Plugin;
    const plugin: Plugin = mod.default ?? mod;
    if (!plugin || typeof plugin !== "object") return null;
    if (!plugin.name) plugin.name = path.basename(file).replace(/\.(m?js|cjs)$/i, "");
    return plugin;
  } catch (error: any) {
    process.stderr.write(`[plugin] failed to load ${file}: ${error.message}\n`);
    return null;
  }
}

export async function loadPlugins(): Promise<Plugin[]> {
  try {
    const entries = await readdir(PLUGIN_DIR, { withFileTypes: true });
    const files = entries
      .filter((entry) => entry.isFile() && /\.(m?js|cjs)$/i.test(entry.name))
      .map((entry) => path.join(PLUGIN_DIR, entry.name));
    const plugins = await Promise.all(files.map(importPlugin));
    return plugins.filter((plugin): plugin is Plugin => plugin !== null);
  } catch (error: any) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}
