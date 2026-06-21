import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ToolModule } from "../types/index.js";
import { resolveToolPath } from "./paths.js";
import { previewDiff } from "../utils/diff.js";
import { loadProjectRules, pathViolation } from "../services/projectRules.js";

async function askApproval(
  ctx: { rl?: import("node:readline/promises").Interface; interactive?: boolean },
  question: string,
  diff?: string,
): Promise<boolean> {
  if (!ctx.interactive || !ctx.rl) return false;
  if (diff) {
    console.error("\n" + diff + "\n");
  }
  const answer = await ctx.rl.question(`${question} [y/N] `);
  return /^y(es)?$/i.test(answer.trim());
}

export const writeFileTool: ToolModule = {
  name: "write_file",
  description: "Create or completely replace a UTF-8 text file. Shows a diff preview before applying when approvals are required.",
  schema: {
    type: "object",
    required: ["path", "content"],
    properties: { path: { type: "string" }, content: { type: "string" } },
  },
  async run(input, ctx) {
    if (ctx.config.sandbox_mode === "read-only") throw new Error("File writes are disabled in read-only mode.");
    const target = await resolveToolPath(ctx.config, input.path, true);
    const rel = path.relative(ctx.config.workspace, target);
    const rules = await loadProjectRules(ctx.config.workspace).catch(() => null);
    if (rules) {
      const violation = pathViolation(rules, rel);
      if (violation) throw new Error(`write_file: refused — ${rel} matches forbidden_paths rule "${violation}".`);
    }
    let priorContent = "";
    try { priorContent = await readFile(target, "utf8"); } catch {}
    if (ctx.config.approval_policy === "untrusted") {
      const diff = previewDiff(priorContent, input.content);
      if (!(await askApproval(ctx, `Allow write_file on ${rel}?`, diff))) {
        throw new Error("User denied file edit.");
      }
    }
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, input.content, "utf8");
    return `Wrote ${Buffer.byteLength(input.content)} bytes to ${rel}.`;
  },
};

export const replaceInFileTool: ToolModule = {
  name: "replace_in_file",
  description: "Replace one exact text occurrence in a UTF-8 file. Shows a diff preview before applying when approvals are required.",
  schema: {
    type: "object",
    required: ["path", "old_text", "new_text"],
    properties: { path: { type: "string" }, old_text: { type: "string" }, new_text: { type: "string" } },
  },
  async run(input, ctx) {
    if (ctx.config.sandbox_mode === "read-only") throw new Error("File writes are disabled in read-only mode.");
    const target = await resolveToolPath(ctx.config, input.path, true);
    const rel = path.relative(ctx.config.workspace, target);
    const rules = await loadProjectRules(ctx.config.workspace).catch(() => null);
    if (rules) {
      const violation = pathViolation(rules, rel);
      if (violation) throw new Error(`replace_in_file: refused — ${rel} matches forbidden_paths rule "${violation}".`);
    }
    const content = await readFile(target, "utf8");
    const occurrences = content.split(input.old_text).length - 1;
    if (occurrences !== 1) throw new Error(`Expected old_text exactly once, found ${occurrences} occurrences.`);
    const updated = content.replace(input.old_text, input.new_text);
    if (ctx.config.approval_policy === "untrusted") {
      const diff = previewDiff(content, updated);
      if (!(await askApproval(ctx, `Allow replace_in_file on ${rel}?`, diff))) {
        throw new Error("User denied file edit.");
      }
    }
    await writeFile(target, updated, "utf8");
    return `Updated ${rel}.`;
  },
};
