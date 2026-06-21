import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { HOME_DIR } from "../utils/paths.js";

// Plugin manifest + marketplace.
//
// Each plugin lives under ~/.infrencex/plugins/<name>/ and contains:
//
//   plugin.json     — manifest (this file format)
//   index.mjs       — entry; default-exports { name, commands?, tools? }
//   skills/         — optional skill markdown files
//   themes/         — optional theme json files
//   state/          — plugin-managed persistent state (survives updates)
//   secrets.json    — chmod 0600, never logged
//
// Manifest:
//
//   {
//     "name":          "@infrencex/datadog",
//     "version":       "1.4.0",
//     "description":   "Datadog logs + metrics tools",
//     "homepage":      "https://...",
//     "license":       "MIT",
//     "engines":       { "infrencex": ">=0.4.0" },
//     "capabilities":  ["network", "filesystem-read"],
//     "config_prompts": [
//       { "key": "DATADOG_API_KEY", "label": "Datadog API key", "secret": true },
//       { "key": "DATADOG_SITE",    "label": "Datadog site",    "default": "datadoghq.com" }
//     ],
//     "skills":        ["skills/datadog-search.md"],
//     "themes":        ["themes/datadog.json"],
//     "external_servers": [
//       { "name": "datadog-mcp", "url": "https://...", "auth": { "header": "DD-API-KEY", "env": "DATADOG_API_KEY" } }
//     ],
//     "dependencies":  ["@infrencex/core"]
//   }
//
// Registries:
//
//   ~/.infrencex/plugin-registries.json   (admin or user list of trusted sources)
//
// Each registry is either a JSON index URL (returning {plugins:[...]}) or a
// directory URL (returning { name, version, tarball_url }). Internal
// org registries are configured here; a per-machine policy file can lock
// the allowed registries (see managedSettings).

export const PLUGIN_ROOT = path.join(HOME_DIR, "plugins");
export const REGISTRY_FILE = path.join(HOME_DIR, "plugin-registries.json");
export const PLUGIN_STATE_ROOT = path.join(HOME_DIR, "plugin-state");

export interface PluginManifest {
  name: string;
  version: string;
  description?: string;
  homepage?: string;
  license?: string;
  engines?: { infrencex?: string };
  capabilities?: string[];
  config_prompts?: Array<{ key: string; label: string; default?: string; secret?: boolean }>;
  skills?: string[];
  themes?: string[];
  external_servers?: Array<{ name: string; url: string; auth?: { header?: string; env?: string; query?: string } }>;
  dependencies?: string[];
  entry?: string; // defaults to index.mjs
}

export interface PluginRegistryEntry {
  id: string;
  url: string;
  trust: "trusted" | "untrusted";
  description?: string;
}

export interface InstalledPlugin {
  manifest: PluginManifest;
  dir: string;
  installed_at: string;
  enabled: boolean;
}

async function exists(p: string): Promise<boolean> {
  try { await stat(p); return true; } catch { return false; }
}

async function ensureRoot(): Promise<void> {
  await mkdir(PLUGIN_ROOT, { recursive: true, mode: 0o700 });
  await mkdir(PLUGIN_STATE_ROOT, { recursive: true, mode: 0o700 });
}

export async function listRegistries(): Promise<PluginRegistryEntry[]> {
  try {
    const text = await readFile(REGISTRY_FILE, "utf8");
    const parsed = JSON.parse(text);
    return Array.isArray(parsed?.registries) ? parsed.registries : [];
  } catch {
    return [];
  }
}

export async function addRegistry(entry: PluginRegistryEntry): Promise<void> {
  const current = await listRegistries();
  const without = current.filter((r) => r.id !== entry.id);
  without.push(entry);
  await mkdir(HOME_DIR, { recursive: true, mode: 0o700 });
  await writeFile(REGISTRY_FILE, JSON.stringify({ registries: without }, null, 2) + "\n", { mode: 0o600 });
}

export async function removeRegistry(id: string): Promise<void> {
  const current = await listRegistries();
  await writeFile(REGISTRY_FILE, JSON.stringify({ registries: current.filter((r) => r.id !== id) }, null, 2) + "\n", { mode: 0o600 });
}

function manifestPath(dir: string): string {
  return path.join(dir, "plugin.json");
}

export async function loadInstalledPlugins(): Promise<InstalledPlugin[]> {
  await ensureRoot();
  let entries;
  try { entries = await readdir(PLUGIN_ROOT, { withFileTypes: true }); } catch { return []; }
  const out: InstalledPlugin[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(PLUGIN_ROOT, entry.name);
    if (!(await exists(manifestPath(dir)))) continue;
    try {
      const manifest = JSON.parse(await readFile(manifestPath(dir), "utf8")) as PluginManifest;
      const enabledFile = path.join(dir, ".disabled");
      const enabled = !(await exists(enabledFile));
      let installedAt = new Date().toISOString();
      try { installedAt = (await stat(manifestPath(dir))).mtime.toISOString(); } catch { /* keep */ }
      out.push({ manifest, dir, installed_at: installedAt, enabled });
    } catch {
      // skip corrupt
    }
  }
  out.sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
  return out;
}

export function validateManifest(manifest: unknown): { ok: boolean; errors: string[]; manifest?: PluginManifest } {
  const errors: string[] = [];
  if (!manifest || typeof manifest !== "object") {
    return { ok: false, errors: ["manifest is not an object"] };
  }
  const m = manifest as PluginManifest;
  if (!m.name || typeof m.name !== "string") errors.push("name is required (string)");
  else if (!/^@?[\w./-]+$/.test(m.name)) errors.push(`name "${m.name}" contains illegal characters`);
  if (!m.version || typeof m.version !== "string") errors.push("version is required (string)");
  else if (!/^\d+\.\d+\.\d+/.test(m.version)) errors.push("version must look like semver");
  if (m.capabilities) {
    const allowed = new Set(["network", "filesystem-read", "filesystem-write", "shell", "gui", "external-server", "secrets"]);
    for (const cap of m.capabilities) {
      if (!allowed.has(cap)) errors.push(`unknown capability "${cap}"`);
    }
  }
  if (m.engines?.infrencex && !/^[\d.<>=^~* ]+$/.test(m.engines.infrencex)) {
    errors.push(`engines.infrencex "${m.engines.infrencex}" is not a valid range`);
  }
  return { ok: errors.length === 0, errors, manifest: errors.length === 0 ? m : undefined };
}

// Local install: point at an unpacked directory or a single .mjs entry.
// Remote install (tarball/zip from registry) is gated behind --allow-net
// because pulling code from the internet should always be a deliberate
// action.
export async function installLocal(sourceDir: string): Promise<{ ok: boolean; dir?: string; manifest?: PluginManifest; errors: string[] }> {
  await ensureRoot();
  const manifestSrc = path.join(sourceDir, "plugin.json");
  if (!(await exists(manifestSrc))) {
    return { ok: false, errors: [`no plugin.json in ${sourceDir}`] };
  }
  const manifest = JSON.parse(await readFile(manifestSrc, "utf8"));
  const validation = validateManifest(manifest);
  if (!validation.ok || !validation.manifest) return { ok: false, errors: validation.errors };
  const target = path.join(PLUGIN_ROOT, sanitizeName(validation.manifest.name));
  // Atomic-ish: move-aside existing.
  if (await exists(target)) {
    await rm(target + ".old", { recursive: true, force: true });
    try { await rm(target, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  await mkdir(target, { recursive: true, mode: 0o700 });
  await copyDir(sourceDir, target);
  // Ensure secrets.json gets correct perms.
  const secrets = path.join(target, "secrets.json");
  if (await exists(secrets)) {
    try { const { chmod } = await import("node:fs/promises"); await chmod(secrets, 0o600); } catch { /* ignore */ }
  }
  return { ok: true, dir: target, manifest: validation.manifest, errors: [] };
}

async function copyDir(src: string, dest: string): Promise<void> {
  await mkdir(dest, { recursive: true, mode: 0o700 });
  const entries = await readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyDir(s, d);
    } else if (entry.isFile()) {
      const { copyFile } = await import("node:fs/promises");
      await copyFile(s, d);
    }
  }
}

function sanitizeName(name: string): string {
  return name.replace(/[/@]/g, "_");
}

export async function uninstall(name: string): Promise<{ ok: boolean; message: string }> {
  const dir = path.join(PLUGIN_ROOT, sanitizeName(name));
  if (!(await exists(dir))) return { ok: false, message: `no installed plugin "${name}"` };
  await rm(dir, { recursive: true, force: true });
  return { ok: true, message: `removed ${name}` };
}

export async function setEnabled(name: string, enabled: boolean): Promise<{ ok: boolean; message: string }> {
  const dir = path.join(PLUGIN_ROOT, sanitizeName(name));
  if (!(await exists(dir))) return { ok: false, message: `no installed plugin "${name}"` };
  const flag = path.join(dir, ".disabled");
  if (enabled) {
    if (await exists(flag)) await rm(flag, { force: true });
    return { ok: true, message: `enabled ${name}` };
  }
  await writeFile(flag, new Date().toISOString(), { mode: 0o600 });
  return { ok: true, message: `disabled ${name}` };
}

// Plugin-scoped persistent state. Survives plugin upgrades because it
// lives outside the plugin install directory.
export async function getPluginState<T = unknown>(name: string, fallback: T): Promise<T> {
  const file = path.join(PLUGIN_STATE_ROOT, sanitizeName(name) + ".json");
  try { return JSON.parse(await readFile(file, "utf8")) as T; } catch { return fallback; }
}

export async function setPluginState(name: string, state: unknown): Promise<void> {
  await ensureRoot();
  const file = path.join(PLUGIN_STATE_ROOT, sanitizeName(name) + ".json");
  await writeFile(file, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
}

export async function readPluginSecrets(name: string): Promise<Record<string, string>> {
  const dir = path.join(PLUGIN_ROOT, sanitizeName(name));
  const file = path.join(dir, "secrets.json");
  try {
    const text = await readFile(file, "utf8");
    return JSON.parse(text) as Record<string, string>;
  } catch {
    return {};
  }
}

export async function writePluginSecrets(name: string, secrets: Record<string, string>): Promise<void> {
  const dir = path.join(PLUGIN_ROOT, sanitizeName(name));
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, "secrets.json");
  await writeFile(file, JSON.stringify(secrets, null, 2) + "\n", { mode: 0o600 });
}

// Remote registry lookup. Each registry returns an index of plugins;
// this is what a marketplace UI would consume.
export interface RegistryIndexEntry {
  name: string;
  version: string;
  description?: string;
  tarball_url?: string;
  manifest_url?: string;
}

export async function fetchRegistryIndex(registryUrl: string, timeoutMs = 8_000): Promise<RegistryIndexEntry[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(registryUrl, { headers: { "User-Agent": "infrencex-cli" }, signal: controller.signal });
    if (!res.ok) return [];
    const data = await res.json();
    if (Array.isArray(data?.plugins)) return data.plugins as RegistryIndexEntry[];
    if (Array.isArray(data)) return data as RegistryIndexEntry[];
    return [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export async function searchRegistries(query: string): Promise<RegistryIndexEntry[]> {
  const registries = await listRegistries();
  const out: RegistryIndexEntry[] = [];
  for (const registry of registries) {
    const items = await fetchRegistryIndex(registry.url);
    const q = query.toLowerCase();
    for (const entry of items) {
      if (!q || entry.name.toLowerCase().includes(q) || (entry.description ?? "").toLowerCase().includes(q)) {
        out.push(entry);
      }
    }
  }
  return out;
}

void os; // ensure node:os not tree-shaken away (used in skillsBootstrap chain)
