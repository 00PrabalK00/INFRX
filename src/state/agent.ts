import type { Config, Session, ToolCall } from "../types/index.js";
import { MAX_AGENT_TURNS } from "../utils/paths.js";
import { trimOutput } from "../utils/text.js";
import { TOOL_INDEX, parseTextToolCalls, toolDefinitions } from "../tools/registry.js";
import { chatWithFailover, heartbeatModel, rankAlternatives } from "../services/failover.js";
import { saveSession } from "../services/session.js";
import { compactMessagesForHandoff } from "../services/memory.js";
import { formatErrors, validateAgainstSchema } from "../utils/jsonschema.js";

// Auto-compact threshold. Once the session exceeds this many bytes of
// raw message content (rough proxy for tokens × 4), we summarize older
// turns before the next request. Keeps long sessions cheap and inside
// the model's context window. Opencode does the same trick.
const AUTO_COMPACT_BYTES = 200_000;

function approxBytes(messages: { content: string; tool_calls?: unknown }[]): number {
  let total = 0;
  for (const m of messages) {
    total += String(m.content ?? "").length;
    if (m.tool_calls) total += JSON.stringify(m.tool_calls).length;
  }
  return total;
}

async function rehydratePinnedFiles(workspace: string, pinned: string[] | undefined): Promise<string> {
  if (!pinned || !pinned.length) return "";
  const fs = await import("node:fs/promises");
  const pathMod = await import("node:path");
  const parts: string[] = [];
  for (const rel of pinned.slice(0, 12)) {
    try {
      const abs = pathMod.resolve(workspace, rel);
      const text = await fs.readFile(abs, "utf8");
      parts.push(`--- ${rel} ---\n${text.length > 8000 ? text.slice(0, 8000) + "\n[truncated]" : text}`);
    } catch {
      parts.push(`--- ${rel} ---\n[unreadable]`);
    }
  }
  return parts.join("\n\n");
}

async function autoCompact(session: { messages: any[]; workspace?: string }, emit: (e: any) => void) {
  if (session.messages.length < 12) return;
  const size = approxBytes(session.messages);
  if (size < AUTO_COMPACT_BYTES) return;
  const summary = compactMessagesForHandoff(session.messages);
  const head = session.messages.find((m: any) => m.role === "system");
  const lastUser = [...session.messages].reverse().find((m: any) => m.role === "user");
  const kept: any[] = [];
  if (head) kept.push(head);
  kept.push({ role: "system", content: `[auto-compacted earlier conversation]\n${summary}` });

  // Rehydrate any pinned files from any active task in this workspace.
  // Pulling files back in after a compaction is the goal's "rehydrate
  // important files when needed" — without it the agent loses critical
  // detail every time the conversation summarizes.
  try {
    if (session.workspace) {
      const { listTasks, loadTask, setLastSummary } = await import("../services/taskStore.js");
      const open = await listTasks({ workspace: session.workspace, limit: 5 });
      const active = open.find((entry) => entry.status === "in_progress" || entry.status === "open" || entry.status === "blocked");
      if (active) {
        const task = await loadTask(active.id);
        const rehydrated = await rehydratePinnedFiles(session.workspace, task?.pinned_files);
        if (rehydrated) {
          kept.push({ role: "system", content: `[rehydrated pinned files for task ${active.id.slice(0, 8)}]\n${rehydrated}` });
        }
        await setLastSummary(active.id, summary).catch(() => undefined);
      }
    }
  } catch {
    // ignore — compaction must never block the loop
  }

  if (lastUser) kept.push(lastUser);
  session.messages = kept;
  emit({ type: "info", text: `auto-compacted: ${size.toLocaleString()} bytes → ${approxBytes(kept).toLocaleString()} bytes` });
}

export interface AgentEvent {
  type: "system" | "user" | "assistant" | "tool" | "error" | "info";
  text: string;
  meta?: Record<string, unknown>;
}

export type EventEmitter = (event: AgentEvent) => void;

export interface RunAgentOptions {
  emit?: EventEmitter;
  rl?: import("node:readline/promises").Interface;
  interactive?: boolean;
}

export async function runAgent(
  session: Session,
  prompt: string,
  config: Config,
  options: RunAgentOptions = {},
): Promise<string> {
  const emit = options.emit ?? (() => {});
  session.model = config.model;
  session.messages.push({ role: "user", content: prompt });
  await saveSession(session);
  emit({ type: "user", text: prompt });

  for (let turn = 0; turn < MAX_AGENT_TURNS; turn += 1) {
    emit({ type: "info", text: turn === 0 ? "Working..." : "Continuing..." });
    await autoCompact(session, emit);
    const recent = session.messages.length <= 90
      ? session.messages
      : [session.messages[0]!, ...session.messages.slice(-89)];

    const heartbeat = await heartbeatModel(config, session.model);
    if (!heartbeat.alive && heartbeat.allocation && config.failover !== false) {
      const targetPrice = heartbeat.entry?.outputPrice ?? config.max_price_per_million ?? Infinity;
      const taskType = heartbeat.entry?.taskType ?? "chat";
      const alternative = rankAlternatives(heartbeat.allocation, session.model, targetPrice, taskType)[0];
      if (alternative) {
        emit({ type: "info", text: `heartbeat: ${session.model} offline, switching to ${alternative.id}` });
        session.model = alternative.id;
        config.model = alternative.id;
      }
    }

    const { response, model: usedModel, swapped, messages: usedMessages } = await chatWithFailover(
      config,
      {
        model: session.model,
        messages: recent,
        ...(config.tool_protocol === "native" ? { tools: toolDefinitions(), tool_choice: "auto" } : {}),
        max_tokens: config.max_tokens,
        max_price_per_million: config.max_price_per_million,
        temperature: 0.1,
      },
      {
        session,
        workspace: config.workspace,
        task: session.task,
        nextStep: session.nextStep,
        log: (message) => emit({ type: "info", text: message }),
      },
    );

    if (swapped) {
      session.model = usedModel;
      config.model = usedModel;
      const injected = usedMessages.find(
        (message) => message.role === "system" && String(message.content ?? "").startsWith("[InfrenceX handoff packet]"),
      );
      if (injected) session.messages.splice(1, 0, injected);
      await saveSession(session);
    }

    const choice = response.choices?.[0];
    const assistant = choice?.message ?? { role: "assistant", content: "" };
    const nativeCalls: ToolCall[] = assistant.tool_calls ?? [];
    const textCalls = nativeCalls.length ? [] : parseTextToolCalls(assistant.content);
    const calls = nativeCalls.length ? nativeCalls : textCalls;
    session.messages.push({
      role: "assistant",
      content: assistant.content ?? "",
      ...(nativeCalls.length ? { tool_calls: nativeCalls } : {}),
    });
    if (response.infrencex?.receipt_id) {
      session.receipts.push({
        id: response.infrencex.receipt_id,
        cost_usd: response.infrencex.total_cost_usd,
        latency_ms: response.infrencex.latency_ms,
      });
    }
    await saveSession(session);

    if (!calls.length) {
      const answer = assistant.content || "(model returned no text)";
      emit({ type: "assistant", text: answer });
      return answer;
    }

    for (const call of calls) {
      emit({ type: "info", text: `tool: ${call.function.name}` });
      const toolStart = Date.now();
      let output: string;
      let status: "ok" | "fail" = "ok";
      let parsedInput: unknown = {};
      try {
        const tool = TOOL_INDEX[call.function.name];
        if (!tool) throw new Error(`Unknown tool: ${call.function.name}`);
        try {
          parsedInput = JSON.parse(call.function.arguments || "{}");
        } catch (parseErr) {
          throw new Error(
            `arguments not valid JSON. Re-emit the call with a strict JSON object that matches the schema: ` +
            JSON.stringify(tool.schema),
          );
        }
        // Hermes-style schema validation BEFORE execution. Bad calls
        // never touch the filesystem / network. The error message is
        // structured so the model can self-correct on the next turn.
        const violations = validateAgainstSchema(parsedInput, tool.schema, "$");
        if (violations.length) {
          throw new Error(
            `arguments failed schema validation for ${tool.name}:\n${formatErrors(violations)}\n` +
            `Schema: ${JSON.stringify(tool.schema)}`,
          );
        }
        // Permission rule evaluation + pre_tool hooks. Either can block.
        const { evaluatePermission } = await import("../services/permissions.js");
        const permission = await evaluatePermission(config, {
          tool: tool.name,
          input: parsedInput as Record<string, unknown>,
        });
        if (permission.decision === "deny") {
          throw new Error(`permission denied for ${tool.name}: ${permission.reason}`);
        }
        const { dispatch } = await import("../services/hooks.js");
        const pre = await dispatch({
          event: "pre_tool",
          workspace: config.workspace,
          tool: tool.name,
          input: parsedInput as Record<string, unknown>,
          session_id: session.id,
        });
        if (pre.blocked) throw new Error(pre.reason ?? `pre_tool hook blocked ${tool.name}`);
        output = await tool.run(parsedInput as any, { config, rl: options.rl, interactive: options.interactive });
      } catch (error: any) {
        output = `ERROR: ${error.message}`;
        status = "fail";
      }
      try {
        const { dispatch } = await import("../services/hooks.js");
        await dispatch({
          event: "post_tool",
          workspace: config.workspace,
          tool: call.function.name,
          input: parsedInput as Record<string, unknown>,
          output: output.slice(0, 4_000),
          status,
          session_id: session.id,
        });
      } catch {
        /* hooks must never break the loop */
      }
      try {
        const { emit: emitTelemetry } = await import("../services/telemetry.js");
        emitTelemetry({
          kind: status === "ok" ? "tool.call" : "tool.error",
          session_id: session.id,
          workspace: config.workspace,
          duration_ms: Date.now() - toolStart,
          ok: status === "ok",
          attrs: { tool: call.function.name },
        });
      } catch {
        /* telemetry is fire-and-forget */
      }
      emit({ type: "tool", text: `${call.function.name}: ${output.slice(0, 200)}` });
      session.messages.push(
        nativeCalls.length
          ? { role: "tool", tool_call_id: call.id, content: trimOutput(output) }
          : { role: "user", content: `Tool result for ${call.function.name}:\n${trimOutput(output)}` },
      );
      await saveSession(session);
    }
  }
  throw new Error(`Agent exceeded ${MAX_AGENT_TURNS} model turns.`);
}
