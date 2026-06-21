import type { ToolModule } from "../types/index.js";
import {
  createCheckpoint,
  destroyCheckpoint,
  listCheckpoints,
  loadCheckpoint,
  rewindCheckpoint,
} from "../services/checkpoints.js";

export const checkpointCreateTool: ToolModule = {
  name: "checkpoint_create",
  description:
    "Snapshot the workspace before a risky change. Uses git when available (records HEAD + working diff), otherwise copies the listed files into a blob checkpoint. Returns the checkpoint id.",
  schema: {
    type: "object",
    required: ["label"],
    properties: {
      label: { type: "string", description: 'Short description, e.g. "before refactor".' },
      paths: { type: "array", items: { type: "string" }, description: "Workspace-relative files for blob engine (ignored when git is used)." },
      notes: { type: "string" },
      prefer_engine: { type: "string", enum: ["auto", "git", "blob"] },
    },
  },
  async run(input, ctx) {
    const cp = await createCheckpoint({
      workspace: ctx.config.workspace,
      label: String(input.label),
      paths: Array.isArray(input.paths) ? input.paths.map(String) : undefined,
      notes: input.notes ? String(input.notes) : undefined,
      prefer_engine: (input.prefer_engine as any) ?? "auto",
    });
    return [
      `Checkpoint ${cp.id}`,
      `engine: ${cp.engine}`,
      `label: ${cp.label}`,
      cp.engine === "git" ? `head: ${cp.head_ref?.slice(0, 8) ?? "?"}` : `files: ${cp.blob_count} (${cp.blob_bytes} bytes)`,
    ].join("\n");
  },
};

export const checkpointListTool: ToolModule = {
  name: "checkpoint_list",
  description: "List recent checkpoints in this workspace.",
  schema: { type: "object", properties: {} },
  async run(_input, ctx) {
    const items = await listCheckpoints(ctx.config.workspace);
    if (!items.length) return "(no checkpoints)";
    return items
      .slice(0, 30)
      .map((entry) => `${entry.id.slice(0, 8)} · ${entry.engine.padEnd(4)} · ${entry.created_at} · ${entry.label}`)
      .join("\n");
  },
};

export const checkpointShowTool: ToolModule = {
  name: "checkpoint_show",
  description: "Show full metadata for a checkpoint.",
  schema: { type: "object", required: ["id"], properties: { id: { type: "string" } } },
  async run(input) {
    const cp = await loadCheckpoint(String(input.id));
    if (!cp) return `No checkpoint ${input.id}.`;
    return JSON.stringify(cp, null, 2);
  },
};

export const checkpointRewindTool: ToolModule = {
  name: "checkpoint_rewind",
  description:
    "Roll the workspace back to a checkpoint. For blob checkpoints, copies files back. For git checkpoints, prints the exact git commands you need (we never `reset --hard` automatically).",
  schema: {
    type: "object",
    required: ["id"],
    properties: { id: { type: "string" }, dry_run: { type: "boolean" } },
  },
  async run(input) {
    const result = await rewindCheckpoint(String(input.id), { dry_run: Boolean(input.dry_run) });
    return `${result.ok ? "OK" : "FAIL"}  ·  restored=${result.restored}\n${result.message}`;
  },
};

export const checkpointDestroyTool: ToolModule = {
  name: "checkpoint_destroy",
  description: "Delete a checkpoint and its stored blobs.",
  schema: { type: "object", required: ["id"], properties: { id: { type: "string" } } },
  async run(input) {
    const result = await destroyCheckpoint(String(input.id));
    return result.ok ? `Destroyed ${input.id}.` : `Failed to destroy ${input.id}.`;
  },
};
