import type { ToolModule } from "../types/index.js";
import { runProcess } from "../services/sandbox.js";
import { resolveToolPath } from "./paths.js";

export const searchFilesTool: ToolModule = {
  name: "search_files",
  description: "Search workspace text using ripgrep.",
  schema: {
    type: "object",
    required: ["query"],
    properties: { query: { type: "string" }, path: { type: "string" }, glob: { type: "string" } },
  },
  async run(input, ctx) {
    const target = await resolveToolPath(ctx.config, input.path ?? ".");
    const args = ["-n", "--hidden", "--glob", "!.git/**", "--glob", "!node_modules/**", "--glob", "!dist/**"];
    if (input.glob) args.push("--glob", input.glob);
    args.push("--", input.query, target);
    return runProcess("rg", args, { cwd: ctx.config.workspace, timeout: 30_000 });
  },
};
