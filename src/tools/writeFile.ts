import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ToolModule } from "../types/index.js";
import { resolveToolPath } from "./paths.js";

async function askApproval(ctx: { rl?: import("node:readline/promises").Interface; interactive?: boolean }, question: string): Promise<boolean> {
  if (!ctx.interactive || !ctx.rl) return false;
  const answer = await ctx.rl.question(`${question} [y/N] `);
  return /^y(es)?$/i.test(answer.trim());
}

export const writeFileTool: ToolModule = {
  name: "write_file",
  description: "Create or completely replace a UTF-8 text file.",
  schema: {
    type: "object",
    required: ["path", "content"],
    properties: { path: { type: "string" }, content: { type: "string" } },
  },
  async run(input, ctx) {
    if (ctx.config.sandbox_mode === "read-only") throw new Error("File writes are disabled in read-only mode.");
    const target = await resolveToolPath(ctx.config, input.path, true);
    if (ctx.config.approval_policy === "untrusted" && !(await askApproval(ctx, `Allow write_file on ${path.relative(ctx.config.workspace, target)}?`))) {
      throw new Error("User denied file edit.");
    }
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, input.content, "utf8");
    return `Wrote ${Buffer.byteLength(input.content)} bytes to ${path.relative(ctx.config.workspace, target)}.`;
  },
};

export const replaceInFileTool: ToolModule = {
  name: "replace_in_file",
  description: "Replace one exact text occurrence in a UTF-8 file.",
  schema: {
    type: "object",
    required: ["path", "old_text", "new_text"],
    properties: { path: { type: "string" }, old_text: { type: "string" }, new_text: { type: "string" } },
  },
  async run(input, ctx) {
    if (ctx.config.sandbox_mode === "read-only") throw new Error("File writes are disabled in read-only mode.");
    const target = await resolveToolPath(ctx.config, input.path, true);
    if (ctx.config.approval_policy === "untrusted" && !(await askApproval(ctx, `Allow replace_in_file on ${path.relative(ctx.config.workspace, target)}?`))) {
      throw new Error("User denied file edit.");
    }
    const content = await readFile(target, "utf8");
    const occurrences = content.split(input.old_text).length - 1;
    if (occurrences !== 1) throw new Error(`Expected old_text exactly once, found ${occurrences} occurrences.`);
    await writeFile(target, content.replace(input.old_text, input.new_text), "utf8");
    return `Updated ${path.relative(ctx.config.workspace, target)}.`;
  },
};
