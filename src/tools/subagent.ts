import type { ToolModule } from "../types/index.js";
import { cancelSubagent, getSubagent, listSubagents, spawnSubagent, waitSubagent } from "../agents/subagent.js";
import { modelForRole, type AgentRole } from "../services/modelRouter.js";

const ROLE_VALUES: AgentRole[] = [
  "default", "planner", "retriever", "implementer", "tester", "reviewer", "documenter", "security",
];

export const spawnAgentTool: ToolModule = {
  name: "spawn_agent",
  description: "Spawn a parallel subagent. Pass `role` to route to a specialized model (planner/retriever/implementer/tester/reviewer/documenter/security). Returns an agent_id; use wait_agent to collect the result.",
  schema: {
    type: "object",
    required: ["task"],
    properties: {
      task: { type: "string", description: "Self-contained task description for the subagent." },
      model: { type: "string", description: "Explicit model id override. Wins over `role`." },
      role: { type: "string", enum: ROLE_VALUES, description: "Agent role; routed via the model router (see /route)." },
      read_only: { type: "boolean", description: "When false, the subagent may write files and run shell commands. Default true." },
    },
  },
  async run(input, ctx) {
    const role = (typeof input.role === "string" ? input.role : "default") as AgentRole;
    const routedModel = input.model ? String(input.model) : modelForRole(ctx.config, role);
    const id = await spawnSubagent(ctx.config, {
      task: String(input.task ?? "").trim(),
      model: routedModel,
      readOnly: input.read_only !== false,
    });
    return JSON.stringify({ agent_id: id, status: "running", role, model: routedModel });
  },
};

export const waitAgentTool: ToolModule = {
  name: "wait_agent",
  description: "Block until the named subagent finishes (or timeout). Returns the final assistant message.",
  schema: {
    type: "object",
    required: ["agent_id"],
    properties: {
      agent_id: { type: "string" },
      timeout_ms: { type: "integer", minimum: 1000, maximum: 600000 },
    },
  },
  async run(input) {
    const record = await waitSubagent(String(input.agent_id), Number(input.timeout_ms ?? 600_000));
    return JSON.stringify({
      agent_id: record.id,
      status: record.status,
      model: record.model,
      finished_at: record.finishedAt,
      result: record.result ?? null,
      error: record.error ?? null,
    });
  },
};

export const listAgentsTool: ToolModule = {
  name: "list_agents",
  description: "List subagents spawned during this CLI session.",
  schema: { type: "object", properties: {} },
  async run() {
    return JSON.stringify(
      listSubagents().map((record) => ({
        id: record.id,
        task: record.task,
        model: record.model,
        status: record.status,
        created_at: record.createdAt,
        finished_at: record.finishedAt,
      })),
    );
  },
};

export const getAgentTool: ToolModule = {
  name: "get_agent_result",
  description: "Fetch the current state of a subagent without blocking.",
  schema: {
    type: "object",
    required: ["agent_id"],
    properties: { agent_id: { type: "string" } },
  },
  async run(input) {
    const record = getSubagent(String(input.agent_id));
    if (!record) throw new Error(`Unknown agent: ${input.agent_id}`);
    return JSON.stringify({
      agent_id: record.id,
      status: record.status,
      result: record.result ?? null,
      error: record.error ?? null,
    });
  },
};

export const cancelAgentTool: ToolModule = {
  name: "cancel_agent",
  description: "Cancel a running subagent.",
  schema: {
    type: "object",
    required: ["agent_id"],
    properties: { agent_id: { type: "string" } },
  },
  async run(input) {
    const ok = cancelSubagent(String(input.agent_id));
    return JSON.stringify({ agent_id: String(input.agent_id), cancelled: ok });
  },
};
