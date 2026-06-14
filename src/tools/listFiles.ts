import { readdir } from "node:fs/promises";
import path from "node:path";
import type { ToolModule } from "../types/index.js";
import { resolveToolPath } from "./paths.js";

async function walkFiles(root: string, depth: number, currentDepth = 0): Promise<string[]> {
  const result: string[] = [];
  const ignored = new Set([".git", "node_modules", "dist", "dist-server", "test-results", "playwright-report"]);
  for (const item of (await readdir(root, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (ignored.has(item.name)) continue;
    const target = path.join(root, item.name);
    result.push(target);
    if (item.isDirectory() && currentDepth < depth) result.push(...(await walkFiles(target, depth, currentDepth + 1)));
    if (result.length >= 500) return result.slice(0, 500);
  }
  return result;
}

export const listFilesTool: ToolModule = {
  name: "list_files",
  description: "List files and directories in the active workspace.",
  schema: {
    type: "object",
    properties: { path: { type: "string" }, depth: { type: "integer", minimum: 0, maximum: 4 } },
  },
  async run(input, ctx) {
    const root = await resolveToolPath(ctx.config, input.path ?? ".");
    const files = await walkFiles(root, Math.min(4, Number(input.depth ?? 1)));
    return files.map((item) => path.relative(ctx.config.workspace, item) || ".").join("\n");
  },
};
