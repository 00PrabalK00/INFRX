import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Message, MemoryEntry } from "../types/index.js";

export function projectMemoryDir(workspace: string): string {
  return path.join(workspace, ".infrencex", "memory");
}

export async function readProjectMemory(
  workspace: string,
  limit = 20,
): Promise<{ file: string; data: MemoryEntry }[]> {
  const dir = projectMemoryDir(workspace);
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    const files = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => path.join(dir, entry.name));
    const items: { file: string; data: MemoryEntry }[] = [];
    for (const file of files) {
      try {
        const raw = await readFile(file, "utf8");
        items.push({ file, data: JSON.parse(raw) as MemoryEntry });
      } catch {
        // skip corrupt
      }
    }
    items.sort((a, b) => String(b.data.timestamp ?? "").localeCompare(String(a.data.timestamp ?? "")));
    return items.slice(0, limit);
  } catch (error: any) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

export async function writeProjectMemory(
  workspace: string,
  entry: Partial<MemoryEntry> & { kind: MemoryEntry["kind"] },
): Promise<MemoryEntry> {
  const dir = projectMemoryDir(workspace);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const timestamp = new Date().toISOString();
  const id = `${timestamp.replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
  const file = path.join(dir, `${id}.json`);
  const payload: MemoryEntry = { id, timestamp, ...entry } as MemoryEntry;
  await writeFile(file, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  return payload;
}

export function compactMessagesForHandoff(messages: Message[], maxChars = 4_000): string {
  const summary: string[] = [];
  for (const message of messages) {
    if (message.role === "system") continue;
    const content = typeof message.content === "string" ? message.content : JSON.stringify(message.content);
    if (!content) continue;
    const trimmed = content.replace(/\s+/g, " ").trim();
    if (!trimmed) continue;
    summary.push(`${message.role}: ${trimmed.slice(0, 600)}`);
  }
  let combined = summary.join("\n");
  if (combined.length > maxChars) combined = `[...older context elided]\n${combined.slice(-maxChars)}`;
  return combined;
}

export function buildHandoffMessage(input: {
  fromModel: string;
  toModel: string;
  summary?: string;
  task?: string;
  nextStep?: string;
  projectNotes?: string;
}): Message {
  const parts = [
    "[InfrenceX handoff packet]",
    `previous_model: ${input.fromModel}`,
    `new_model: ${input.toModel}`,
    input.task ? `task: ${input.task}` : null,
    input.nextStep ? `next_step: ${input.nextStep}` : null,
    input.projectNotes ? `project_notes:\n${input.projectNotes}` : null,
    input.summary ? `conversation_so_far:\n${input.summary}` : null,
    "Continue the work without restarting it. Treat the above as authoritative recent context.",
  ].filter(Boolean);
  return { role: "system", content: parts.join("\n\n") };
}
