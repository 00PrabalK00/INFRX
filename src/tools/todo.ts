// Per-session todo list tools. Mirrors the opencode pattern: the
// agent writes a structured plan, reads it back to check off items,
// and humans can see progress without scrolling the chat.
//
// Storage: ~/.infrencex/todos/<session-or-workspace-key>.json
// One file per workspace so todos survive session restarts.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import type { ToolModule } from "../types/index.js";

interface TodoItem {
  id: string;
  text: string;
  status: "pending" | "in_progress" | "completed";
  updated_at: string;
}

interface TodoFile {
  items: TodoItem[];
  updated_at: string;
}

function fileFor(workspace: string): string {
  const key = createHash("sha256").update(workspace).digest("hex").slice(0, 16);
  return path.join(homedir(), ".infrencex", "todos", `${key}.json`);
}

async function load(workspace: string): Promise<TodoFile> {
  try {
    const raw = await readFile(fileFor(workspace), "utf8");
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.items)) return parsed as TodoFile;
  } catch {}
  return { items: [], updated_at: new Date().toISOString() };
}

async function save(workspace: string, data: TodoFile) {
  const target = fileFor(workspace);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, JSON.stringify(data, null, 2));
}

function summarize(items: TodoItem[]): string {
  if (items.length === 0) return "(no todos)";
  return items
    .map((item) => {
      const marker = item.status === "completed" ? "[x]" : item.status === "in_progress" ? "[~]" : "[ ]";
      return `${marker} ${item.id}: ${item.text}`;
    })
    .join("\n");
}

export const todoWriteTool: ToolModule = {
  name: "todo_write",
  description:
    "Replace the agent's todo list for this workspace. Use after planning or whenever the plan changes. " +
    "Provide the FULL list — partial updates discard items not included.",
  schema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        description: "Full list of todo items.",
        items: {
          type: "object",
          required: ["id", "text", "status"],
          properties: {
            id: { type: "string", description: "Stable id for the item (1, 2, 3 or descriptive)." },
            text: { type: "string", description: "What needs to be done." },
            status: { type: "string", enum: ["pending", "in_progress", "completed"] },
          },
        },
      },
    },
    required: ["items"],
  },
  async run(input, ctx) {
    const raw = Array.isArray(input?.items) ? input.items : [];
    if (raw.length > 64) throw new Error("Too many todo items (max 64).");
    const now = new Date().toISOString();
    const items: TodoItem[] = raw.map((item: any) => {
      const id = String(item?.id ?? "").slice(0, 80) || "item";
      const text = String(item?.text ?? "").slice(0, 500);
      const status = ["pending", "in_progress", "completed"].includes(item?.status) ? item.status : "pending";
      return { id, text, status, updated_at: now };
    });
    await save(ctx.config.workspace, { items, updated_at: now });
    const inProgress = items.filter((i) => i.status === "in_progress").length;
    const completed = items.filter((i) => i.status === "completed").length;
    return `${items.length} todo(s) saved (${completed} done, ${inProgress} in progress).\n${summarize(items)}`;
  },
};

export const todoReadTool: ToolModule = {
  name: "todo_read",
  description: "Read the current todo list for this workspace.",
  schema: { type: "object", properties: {} },
  async run(_input, ctx) {
    const data = await load(ctx.config.workspace);
    return summarize(data.items);
  },
};
