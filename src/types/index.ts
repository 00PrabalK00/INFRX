export type SandboxMode = "read-only" | "workspace-write" | "danger-full-access";
export type ApprovalPolicy = "untrusted" | "on-request" | "never";
export type ToolProtocol = "text" | "native";

export interface Config {
  gateway: string;
  model: string;
  max_price_per_million: number;
  max_tokens: number;
  tool_protocol: ToolProtocol;
  sandbox_mode: SandboxMode;
  approval_policy: ApprovalPolicy;
  command_timeout_ms: number;
  workspace: string;
  project_trusted: boolean;
  failover?: boolean;
  // Plan-first mode: the agent emits a plan + asks for confirmation
  // before executing tools. Hermes-style.
  plan_mode?: boolean;
  // Persona preset that swaps the system prompt prelude. Built-ins:
  // default | coder | researcher | sysadmin | reviewer.
  persona?: string;
  // Authentication mode chosen at setup time. Used by adapters to know
  // whether the API key in auth.json is an InfrenceX key, a third-party
  // provider key (BYOK), or a custom gateway secret.
  auth_mode?: "infrencex" | "byok" | "custom";
  // When auth_mode === "byok", the provider id (anthropic, openai,
  // groq, together, openrouter, …).
  byok_provider?: string;
  // Reasoning effort. low → cheap/fast, medium → default,
  // high/max → larger reasoning budget. Adapters can map this to
  // provider-specific knobs.
  effort?: "low" | "medium" | "high" | "max";
}

export interface Message {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_call_id?: string;
  tool_calls?: ToolCall[];
}

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface Receipt {
  id: string;
  cost_usd?: number;
  latency_ms?: number;
}

export interface Session {
  id: string;
  created_at: string;
  updated_at: string;
  workspace: string;
  model: string;
  messages: Message[];
  receipts: Receipt[];
  task?: string;
  nextStep?: string;
  transient?: boolean;
}

export interface AllocationEntry {
  id: string;
  live: boolean;
  taskType: string;
  outputPrice?: number;
  sellers: number;
}

export interface KeyInfo {
  prefix?: string;
  name?: string;
  allowedModels?: string[];
  defaultModel?: string;
  lifetimeTokensUsed?: number;
  lifetimeTokenLimit?: number;
  lifetimeSpentUsd?: number;
  lifetimeSpendLimitUsd?: number;
  spentUsd?: number;
  monthlyLimitUsd?: number;
}

export interface Allocation {
  key: KeyInfo;
  models: AllocationEntry[];
}

export interface ApiError extends Error {
  status?: number;
  code?: string;
}

export interface MemoryEntry {
  id: string;
  timestamp: string;
  kind: "note" | "handoff" | "failover";
  note?: string;
  task?: string;
  nextStep?: string;
  fromModel?: string;
  toModel?: string;
  reason?: string;
  summary?: string;
}

export interface CommandContext {
  config: Config;
  positional: string[];
  options: Record<string, string | boolean>;
  session?: Session;
  rl?: import("node:readline/promises").Interface;
  interactive?: boolean;
}

export interface CommandModule {
  name: string;
  aliases?: string[];
  description: string;
  usage?: string;
  hidden?: boolean;
  interactiveOnly?: boolean;
  cliOnly?: boolean;
  run: (ctx: CommandContext) => Promise<void> | void;
}

export interface ToolModule {
  name: string;
  description: string;
  schema: Record<string, unknown>;
  run: (input: any, ctx: { config: Config; interactive?: boolean; rl?: import("node:readline/promises").Interface }) => Promise<string>;
}
