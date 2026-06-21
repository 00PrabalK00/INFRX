import type { ToolModule } from "../types/index.js";
import {
  addRegistry,
  fetchRegistryIndex,
  installLocal,
  listRegistries,
  loadInstalledPlugins,
  readPluginSecrets,
  removeRegistry,
  searchRegistries,
  setEnabled,
  uninstall,
  validateManifest,
  writePluginSecrets,
} from "../services/pluginRegistry.js";
import { loadAllClaudeStylePlugins } from "../services/claudePlugins.js";

export const pluginsListTool: ToolModule = {
  name: "plugins_list",
  description: "List installed plugins (InfrenceX + Claude Code formats). Reports enabled state and origin.",
  schema: { type: "object", properties: {} },
  async run(_input, ctx) {
    const native = await loadInstalledPlugins();
    const claude = await loadAllClaudeStylePlugins(ctx.config.workspace);
    const lines: string[] = [];
    if (native.length) {
      lines.push("InfrenceX plugins:");
      for (const entry of native) {
        lines.push(`  ${entry.enabled ? "●" : "○"} ${entry.manifest.name}@${entry.manifest.version}  ${entry.manifest.description ?? ""}`);
      }
    }
    if (claude.length) {
      if (lines.length) lines.push("");
      lines.push("Claude-format plugins:");
      for (const entry of claude) {
        lines.push(`  ● ${entry.name}  (${entry.origin})  cmds=${entry.commands.length} skills=${entry.skills.length} hooks=${entry.hooks.length} agents=${entry.agents.length}`);
      }
    }
    return lines.length ? lines.join("\n") : "(no plugins installed)";
  },
};

export const pluginsInstallTool: ToolModule = {
  name: "plugins_install",
  description: "Install an InfrenceX plugin from a local directory containing plugin.json. Validates the manifest before copying into ~/.infrencex/plugins/.",
  schema: {
    type: "object",
    required: ["source_dir"],
    properties: { source_dir: { type: "string" } },
  },
  async run(input) {
    const result = await installLocal(String(input.source_dir));
    if (!result.ok) return `install failed:\n${result.errors.join("\n")}`;
    return `installed ${result.manifest?.name}@${result.manifest?.version} → ${result.dir}`;
  },
};

export const pluginsUninstallTool: ToolModule = {
  name: "plugins_uninstall",
  description: "Remove an InfrenceX plugin by name.",
  schema: { type: "object", required: ["name"], properties: { name: { type: "string" } } },
  async run(input) {
    const result = await uninstall(String(input.name));
    return result.message;
  },
};

export const pluginsEnableTool: ToolModule = {
  name: "plugins_enable",
  description: "Enable or disable an installed plugin without uninstalling.",
  schema: {
    type: "object",
    required: ["name", "enabled"],
    properties: { name: { type: "string" }, enabled: { type: "boolean" } },
  },
  async run(input) {
    const result = await setEnabled(String(input.name), Boolean(input.enabled));
    return result.message;
  },
};

export const pluginsSecretsTool: ToolModule = {
  name: "plugins_secrets",
  description: "Read or write a plugin's secrets file (chmod 0600). Use action=read to view (redacted), write to overwrite.",
  schema: {
    type: "object",
    required: ["name", "action"],
    properties: {
      name: { type: "string" },
      action: { type: "string", enum: ["read", "write"] },
      data: { type: "object" },
    },
  },
  async run(input) {
    const name = String(input.name);
    if (input.action === "read") {
      const data = await readPluginSecrets(name);
      const redacted = Object.fromEntries(Object.keys(data).map((k) => [k, "***"]));
      return JSON.stringify(redacted, null, 2);
    }
    if (input.action === "write") {
      const data = (input.data && typeof input.data === "object" ? input.data : {}) as Record<string, unknown>;
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(data)) out[k] = String(v);
      await writePluginSecrets(name, out);
      return `wrote ${Object.keys(out).length} keys to ${name} secrets.`;
    }
    return "unknown action";
  },
};

export const pluginsValidateTool: ToolModule = {
  name: "plugins_validate",
  description: "Validate a plugin manifest object.",
  schema: { type: "object", required: ["manifest"], properties: { manifest: { type: "object" } } },
  async run(input) {
    const result = validateManifest(input.manifest);
    return JSON.stringify(result, null, 2);
  },
};

export const pluginsRegistriesTool: ToolModule = {
  name: "plugins_registries",
  description: "List, add, or remove plugin registries. action=list (default), add { id, url, trust }, remove { id }.",
  schema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "add", "remove"] },
      id: { type: "string" },
      url: { type: "string" },
      trust: { type: "string", enum: ["trusted", "untrusted"] },
      description: { type: "string" },
    },
  },
  async run(input) {
    const action = (input.action as string) ?? "list";
    if (action === "list") {
      const items = await listRegistries();
      return items.length ? JSON.stringify(items, null, 2) : "(no registries)";
    }
    if (action === "add") {
      if (!input.id || !input.url) throw new Error("add requires {id, url}");
      await addRegistry({
        id: String(input.id),
        url: String(input.url),
        trust: (input.trust as any) ?? "untrusted",
        description: input.description ? String(input.description) : undefined,
      });
      return `added registry ${input.id}`;
    }
    if (action === "remove") {
      if (!input.id) throw new Error("remove requires {id}");
      await removeRegistry(String(input.id));
      return `removed registry ${input.id}`;
    }
    throw new Error("unknown action");
  },
};

export const pluginsSearchTool: ToolModule = {
  name: "plugins_search",
  description: "Search configured plugin registries for matching plugins.",
  schema: {
    type: "object",
    properties: { query: { type: "string" }, registry: { type: "string", description: "Single registry URL to query (optional)." } },
  },
  async run(input) {
    const query = String(input.query ?? "");
    let items;
    if (input.registry) {
      items = await fetchRegistryIndex(String(input.registry));
      if (query) {
        const q = query.toLowerCase();
        items = items.filter((entry) => entry.name.toLowerCase().includes(q) || (entry.description ?? "").toLowerCase().includes(q));
      }
    } else {
      items = await searchRegistries(query);
    }
    return items.length
      ? items.map((entry) => `${entry.name}@${entry.version}  ${entry.description ?? ""}`).join("\n")
      : "(no matches)";
  },
};
