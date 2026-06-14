import { randomUUID } from "node:crypto";
import type { Config, Message, Session, ToolCall } from "../types/index.js";
import { MAX_AGENT_TURNS } from "../utils/paths.js";
import { trimOutput } from "../utils/text.js";
import { TOOL_INDEX, parseTextToolCalls, toolDefinitions } from "../tools/registry.js";
import { chatWithFailover } from "../services/failover.js";

export type SubagentStatus = "running" | "done" | "error" | "cancelled";

export interface SubagentRecord {
  id: string;
  task: string;
  model: string;
  status: SubagentStatus;
  createdAt: string;
  finishedAt?: string;
  result?: string;
  error?: string;
  abort: AbortController;
  promise: Promise<string>;
}

const REGISTRY = new Map<string, SubagentRecord>();

const READ_ONLY_TOOLS = new Set(["list_files", "read_file", "search_files"]);

export interface SpawnOptions {
  task: string;
  model?: string;
  readOnly?: boolean;
}

function buildSubagentSystem(task: string, readOnly: boolean): string {
  return `You are an InfrenceX subagent. You were spawned to handle a single focused task in parallel with the parent agent.
Your task:
${task}

Rules:
- Stay strictly on task. Do not change scope.
- ${readOnly ? "You may only inspect (list_files, read_file, search_files). No writes, no shell." : "You may write and run shell commands."}
- When the task is complete, reply with a concise final summary and stop calling tools.
- Do not ask clarifying questions. If a decision is required, pick the most reasonable option and note it.`;
}

export async function spawnSubagent(parentConfig: Config, options: SpawnOptions): Promise<string> {
  const id = randomUUID();
  const model = options.model ?? parentConfig.model;
  const readOnly = options.readOnly !== false;
  const abort = new AbortController();
  const childConfig: Config = { ...parentConfig, model };

  const messages: Message[] = [
    { role: "system", content: buildSubagentSystem(options.task, readOnly) },
    { role: "user", content: options.task },
  ];

  const promise = (async (): Promise<string> => {
    for (let turn = 0; turn < MAX_AGENT_TURNS; turn += 1) {
      if (abort.signal.aborted) throw new Error("Subagent cancelled");
      const { response, model: usedModel } = await chatWithFailover(
        childConfig,
        {
          model: childConfig.model,
          messages,
          ...(childConfig.tool_protocol === "native" ? { tools: toolDefinitions(), tool_choice: "auto" } : {}),
          max_tokens: childConfig.max_tokens,
          max_price_per_million: childConfig.max_price_per_million,
          temperature: 0.1,
        },
        { workspace: childConfig.workspace, log: () => {} },
      );
      childConfig.model = usedModel;
      const choice = response.choices?.[0];
      const assistant = choice?.message ?? { role: "assistant", content: "" };
      const nativeCalls: ToolCall[] = assistant.tool_calls ?? [];
      const textCalls = nativeCalls.length ? [] : parseTextToolCalls(assistant.content);
      const calls = nativeCalls.length ? nativeCalls : textCalls;
      messages.push({
        role: "assistant",
        content: assistant.content ?? "",
        ...(nativeCalls.length ? { tool_calls: nativeCalls } : {}),
      });
      if (!calls.length) {
        return assistant.content ?? "";
      }
      for (const call of calls) {
        let output: string;
        try {
          const tool = TOOL_INDEX[call.function.name];
          if (!tool) throw new Error(`Unknown tool: ${call.function.name}`);
          if (readOnly && !READ_ONLY_TOOLS.has(tool.name)) {
            throw new Error(`Subagent is read-only and cannot call ${tool.name}.`);
          }
          const input = JSON.parse(call.function.arguments || "{}");
          output = await tool.run(input, { config: childConfig, interactive: false });
        } catch (error: any) {
          output = `ERROR: ${error.message}`;
        }
        messages.push(
          nativeCalls.length
            ? { role: "tool", tool_call_id: call.id, content: trimOutput(output) }
            : { role: "user", content: `Tool result for ${call.function.name}:\n${trimOutput(output)}` },
        );
      }
    }
    throw new Error(`Subagent ${id} exceeded ${MAX_AGENT_TURNS} turns`);
  })();

  const record: SubagentRecord = {
    id,
    task: options.task,
    model,
    status: "running",
    createdAt: new Date().toISOString(),
    abort,
    promise,
  };
  REGISTRY.set(id, record);

  promise
    .then((result) => {
      record.status = "done";
      record.result = result;
      record.finishedAt = new Date().toISOString();
    })
    .catch((error: Error) => {
      record.status = abort.signal.aborted ? "cancelled" : "error";
      record.error = error.message;
      record.finishedAt = new Date().toISOString();
    });

  return id;
}

export function getSubagent(id: string): SubagentRecord | undefined {
  return REGISTRY.get(id);
}

export function listSubagents(): SubagentRecord[] {
  return [...REGISTRY.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function waitSubagent(id: string, timeoutMs = 600_000): Promise<SubagentRecord> {
  const record = REGISTRY.get(id);
  if (!record) throw new Error(`Unknown subagent: ${id}`);
  if (record.status !== "running") return record;
  await Promise.race([
    record.promise.catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
  return record;
}

export function cancelSubagent(id: string): boolean {
  const record = REGISTRY.get(id);
  if (!record || record.status !== "running") return false;
  record.abort.abort();
  return true;
}

export function unusedSession(_session: Session): void {
  // Reserved hook for future parent/child session linking.
}
