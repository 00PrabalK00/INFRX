import process from "node:process";
import type { Allocation, AllocationEntry, ApiError, Config, Message, Session } from "../types/index.js";
import { api } from "./api.js";
import { allocatedModels } from "./models.js";
import { buildHandoffMessage, compactMessagesForHandoff, readProjectMemory, writeProjectMemory } from "./memory.js";

const RETRYABLE_HTTP_STATUSES = new Set([408, 409, 424, 425, 429, 500, 502, 503, 504]);
const RETRYABLE_ERROR_CODES = new Set([
  "no_executable_capacity",
  "upstream_empty_response",
  "provider_unavailable",
  "runtime_disconnected",
  "rate_limited",
]);

// Same-model retry policy. Three attempts with short backoff so a brief
// upstream 502 doesn't immediately escalate to a model swap.
const SAME_MODEL_ATTEMPTS = 3;
const SAME_MODEL_BACKOFF_MS = [800, 2_000, 4_000];

async function withSameModelRetries<T>(
  run: () => Promise<T>,
  log: (msg: string) => void,
): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < SAME_MODEL_ATTEMPTS; i += 1) {
    try {
      return await run();
    } catch (error) {
      lastError = error;
      if (!isFailoverEligible(error as Error)) throw error;
      if (i === SAME_MODEL_ATTEMPTS - 1) break;
      const delay = SAME_MODEL_BACKOFF_MS[i] ?? 4_000;
      log(`upstream blip (${shortErrorMessage(error)}) — retrying in ${Math.round(delay / 1000)}s…`);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastError;
}

// Trim noisy error messages (HTML pages, multi-line stacks) to a single
// scannable line for log output.
function shortErrorMessage(error: unknown): string {
  const raw = (error as { message?: string } | null)?.message ?? String(error);
  if (/<!doctype|<html/i.test(raw)) return "upstream HTML error page";
  return raw.replace(/\s+/g, " ").slice(0, 160);
}

export function isFailoverEligible(error: ApiError | Error | undefined): boolean {
  const apiError = error as ApiError | undefined;
  if (apiError?.code && RETRYABLE_ERROR_CODES.has(apiError.code)) return true;
  if (typeof apiError?.status === "number" && RETRYABLE_HTTP_STATUSES.has(apiError.status)) return true;
  if (!apiError?.status) {
    const message = String(error?.message ?? "").toLowerCase();
    return /timeout|timed out|fetch failed|network|econnreset|enotfound|socket hang up|aborted/.test(message);
  }
  return false;
}

export function rankAlternatives(
  allocation: Allocation,
  currentModel: string,
  targetPrice: number,
  taskType?: string,
): AllocationEntry[] {
  return allocation.models
    .filter((model) => model.id !== currentModel && model.live && model.sellers > 0)
    .filter((model) => (taskType ? model.taskType === taskType : true))
    .filter((model) => model.outputPrice == null || model.outputPrice <= targetPrice + 1e-9)
    .sort((a, b) => (a.outputPrice ?? Infinity) - (b.outputPrice ?? Infinity));
}

export async function heartbeatModel(
  config: Config,
  modelId: string,
): Promise<{ allocation: Allocation | null; entry: AllocationEntry | null; alive: boolean; error?: Error }> {
  try {
    const allocation = await allocatedModels(config);
    const entry = allocation.models.find((model) => model.id === modelId) ?? null;
    return { allocation, entry, alive: Boolean(entry?.live && (entry?.sellers ?? 0) > 0) };
  } catch (error) {
    return { allocation: null, entry: null, alive: false, error: error as Error };
  }
}

export interface FailoverContext {
  session?: Session;
  workspace?: string;
  task?: string;
  nextStep?: string;
  log?: (message: string) => void;
  disabled?: boolean;
  maxSwaps?: number;
}

export interface ChatPayload {
  model: string;
  messages: Message[];
  max_tokens?: number;
  max_price_per_million?: number;
  temperature?: number;
  tools?: unknown;
  tool_choice?: string;
}

export interface ChatResult {
  response: any;
  model: string;
  swapped: boolean;
  messages: Message[];
}

export async function chatWithFailover(
  config: Config,
  payload: ChatPayload,
  context: FailoverContext = {},
): Promise<ChatResult> {
  const log = context.log ?? ((message: string) => process.stderr.write(`${message}\n`));
  const session = context.session;
  const disabled = config.failover === false || context.disabled;
  const maxSwaps = Number.isFinite(context.maxSwaps) ? Number(context.maxSwaps) : 3;
  const triedModels = new Set<string>();
  let currentModel = payload.model;
  let messages = payload.messages;
  let lastError: Error | undefined;

  for (let attempt = 0; attempt <= maxSwaps; attempt += 1) {
    triedModels.add(currentModel);
    try {
      // Each attempt at a model retries the same upstream a couple of times
      // before falling over. Catches transient Cloudflare 502s / brief
      // provider hiccups without escalating to a model swap.
      const response = await withSameModelRetries(
        () => api(config, "/v1/chat/completions", {
          method: "POST",
          body: JSON.stringify({ ...payload, model: currentModel, messages }),
        }),
        (msg) => log(msg),
      );
      if (currentModel !== payload.model) {
        config.model = currentModel;
        if (session) session.model = currentModel;
      }
      return { response, model: currentModel, swapped: currentModel !== payload.model, messages };
    } catch (error: any) {
      lastError = error;
      if (disabled || !isFailoverEligible(error) || attempt >= maxSwaps) throw error;

      log(`provider error on ${currentModel}: ${shortErrorMessage(error)}`);
      const allocation = await allocatedModels(config).catch(() => null);
      if (!allocation) throw error;
      const live = allocation.models.find((model) => model.id === currentModel);
      const targetPrice = live?.outputPrice ?? payload.max_price_per_million ?? config.max_price_per_million ?? Infinity;
      const taskType = live?.taskType ?? "chat";
      const alternative = rankAlternatives(allocation, currentModel, targetPrice, taskType).find(
        (model) => !triedModels.has(model.id),
      );
      if (!alternative) {
        log("no live alternative at or below current price; giving up");
        throw error;
      }
      log(`failing over to ${alternative.id} ($${alternative.outputPrice ?? "?"}/1M out, ${alternative.sellers} sellers)`);

      const projectNotes = context.workspace
        ? (await readProjectMemory(context.workspace, 5))
            .map((item) => `- ${item.data.timestamp}: ${item.data.summary ?? item.data.note ?? ""}`)
            .join("\n")
        : "";
      const summary = compactMessagesForHandoff(messages);
      const handoff = buildHandoffMessage({
        fromModel: currentModel,
        toModel: alternative.id,
        summary,
        task: context.task ?? session?.task,
        nextStep: context.nextStep ?? session?.nextStep,
        projectNotes,
      });
      const systemMessages = messages.filter((message) => message.role === "system");
      messages = [...systemMessages, handoff, ...messages.filter((message) => message.role !== "system")];

      if (context.workspace) {
        await writeProjectMemory(context.workspace, {
          kind: "failover",
          fromModel: currentModel,
          toModel: alternative.id,
          reason: error.message,
          summary: summary.slice(-800),
        }).catch(() => undefined);
      }

      currentModel = alternative.id;
    }
  }
  throw lastError!;
}
