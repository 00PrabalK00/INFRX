import path from "node:path";
import type { ToolModule } from "../types/index.js";
import { getIndex, recentEdits } from "../services/codeIndex.js";

// Codebase index tools. Run on-demand against the workspace; results are
// cached for ~30 s so back-to-back symbol lookups stay cheap. None of
// these write to disk and none require approval.

export const repoSymbolsTool: ToolModule = {
  name: "repo_symbols",
  description:
    "Search the codebase symbol index for top-level definitions (functions, classes, types, interfaces). Use this before grepping when you want 'where is X defined' or 'list everything matching this name'.",
  schema: {
    type: "object",
    properties: {
      query: { type: "string", description: "Substring or regex (anchored as substring) to match symbol names. Omit to list all." },
      kind: {
        type: "string",
        enum: ["function", "class", "interface", "type", "const", "enum", "struct", "trait", "method"],
        description: "Filter by kind.",
      },
      limit: { type: "integer", description: "Max results (default 80, max 400)." },
      file_glob: { type: "string", description: "Restrict to files whose workspace-relative path contains this substring." },
    },
  },
  async run(input, ctx) {
    const { symbols } = await getIndex(ctx.config.workspace);
    const q = input.query ? String(input.query).toLowerCase() : "";
    const kind = input.kind ? String(input.kind) : "";
    const fileFilter = input.file_glob ? String(input.file_glob) : "";
    const limit = Math.min(400, Math.max(1, Number(input.limit ?? 80)));
    const out = symbols.filter((symbol) => {
      if (q && !symbol.name.toLowerCase().includes(q)) return false;
      if (kind && symbol.kind !== kind) return false;
      if (fileFilter && !symbol.file.includes(fileFilter)) return false;
      return true;
    });
    if (!out.length) return `No symbols matched (query=${q || "*"}, kind=${kind || "*"}, files=${fileFilter || "*"}).`;
    const lines = out
      .slice(0, limit)
      .map((symbol) => `${symbol.file}:${symbol.line}\t${symbol.kind}\t${symbol.name}`);
    const more = out.length > limit ? `\n… ${out.length - limit} more (raise limit or narrow query)` : "";
    return `${out.length} match${out.length === 1 ? "" : "es"} (showing ${Math.min(limit, out.length)}):\n${lines.join("\n")}${more}`;
  },
};

export const repoRecentEditsTool: ToolModule = {
  name: "repo_recent_edits",
  description:
    "List the most recently edited files in the workspace based on git history. Use to discover what the team is working on or to focus context after a long pause.",
  schema: {
    type: "object",
    properties: {
      limit: { type: "integer", description: "Max files (default 20, max 100)." },
    },
  },
  async run(input, ctx) {
    const limit = Math.min(100, Math.max(1, Number(input.limit ?? 20)));
    const edits = await recentEdits(ctx.config.workspace, limit);
    if (!edits.length) return "No recent edits found (not a git repo or empty history).";
    return edits
      .map((edit) => {
        const age = formatAge(edit.ageSeconds);
        const subject = edit.subject.length > 80 ? `${edit.subject.slice(0, 77)}...` : edit.subject;
        return `${edit.path}\t${age}\t${edit.commit.slice(0, 8)}\t${subject}`;
      })
      .join("\n");
  },
};

export const repoDependenciesTool: ToolModule = {
  name: "repo_dependencies",
  description:
    "For a workspace file, list what it imports and what imports it. Useful to understand impact radius before editing or to find call sites.",
  schema: {
    type: "object",
    required: ["file"],
    properties: {
      file: { type: "string", description: "Workspace-relative path." },
    },
  },
  async run(input, ctx) {
    const { graph } = await getIndex(ctx.config.workspace);
    const target = String(input.file).split(path.sep).join("/");
    const imports = graph.imports.get(target) ?? [];
    const importedBy = graph.importedBy.get(target) ?? [];
    if (!imports.length && !importedBy.length) {
      return `No imports recorded for ${target}. (File may not exist, may be outside the indexed set, or imports could not be parsed.)`;
    }
    const importLines = imports.length ? imports.map((spec) => `  ${spec}`).join("\n") : "  (none)";
    const reverseLines = importedBy.length ? importedBy.map((file) => `  ${file}`).join("\n") : "  (none)";
    return `${target}\n\nImports (${imports.length}):\n${importLines}\n\nImported by (${importedBy.length}):\n${reverseLines}`;
  },
};

function formatAge(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)}h`;
  return `${Math.round(seconds / 86_400)}d`;
}
