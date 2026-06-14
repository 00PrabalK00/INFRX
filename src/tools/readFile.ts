import { readFile, stat } from "node:fs/promises";
import type { ToolModule } from "../types/index.js";
import { resolveToolPath } from "./paths.js";

export const readFileTool: ToolModule = {
  name: "read_file",
  description: "Read a UTF-8 text file from the active workspace.",
  schema: {
    type: "object",
    required: ["path"],
    properties: {
      path: { type: "string" },
      start_line: { type: "integer", minimum: 1 },
      end_line: { type: "integer", minimum: 1 },
    },
  },
  async run(input, ctx) {
    const target = await resolveToolPath(ctx.config, input.path);
    const info = await stat(target);
    if (!info.isFile()) throw new Error("Path is not a file.");
    if (info.size > 1_000_000) throw new Error("File exceeds the 1 MB read limit.");
    const lines = (await readFile(target, "utf8")).split(/\r?\n/);
    const start = Math.max(1, Number(input.start_line ?? 1));
    const end = Math.min(lines.length, Number(input.end_line ?? start + 399));
    return lines.slice(start - 1, end).map((line, index) => `${start + index}: ${line}`).join("\n");
  },
};
