import type { ToolModule } from "../types/index.js";
import { readFile } from "node:fs/promises";
import path from "node:path";

// External-system connectors. Lightweight HTTP wrappers — not full MCP
// servers — but they cover the goal's "connect with GitHub, Linear,
// Jira, Slack, databases, logs and deployment systems" pillar for the
// systems users actually reach for.
//
// Auth pattern: each connector pulls its token from an env var. Falls
// back to ~/.infrencex/connectors.json (JSON map). Connectors that
// can't find a token return an explicit "not configured" message so
// the agent reports the gap instead of silently failing.

interface ConnectorAuth {
  linear?: { api_key?: string };
  jira?: { base_url?: string; email?: string; api_token?: string };
  slack?: { bot_token?: string };
  postgres?: { url?: string };
}

async function readConnectorAuth(): Promise<ConnectorAuth> {
  try {
    const home = process.env.HOME || process.env.USERPROFILE;
    if (!home) return {};
    const file = path.join(home, ".infrencex", "connectors.json");
    return JSON.parse(await readFile(file, "utf8")) as ConnectorAuth;
  } catch {
    return {};
  }
}

async function jsonFetch(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<{ status: number; body: any; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 15_000);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const text = await res.text();
    let body: any = text;
    try { body = JSON.parse(text); } catch { /* keep as string */ }
    return { status: res.status, body, text };
  } finally {
    clearTimeout(timer);
  }
}

export const linearIssueTool: ToolModule = {
  name: "linear_issue_view",
  description:
    "Fetch a Linear issue (by identifier like ENG-123) including title, description, status and assignee. Reads LINEAR_API_KEY env or ~/.infrencex/connectors.json::linear.api_key.",
  schema: {
    type: "object",
    required: ["identifier"],
    properties: { identifier: { type: "string", description: "e.g. ENG-123" } },
  },
  async run(input) {
    const auth = await readConnectorAuth();
    const key = process.env.LINEAR_API_KEY || auth.linear?.api_key;
    if (!key) return "linear_issue_view: LINEAR_API_KEY not set. Add it via env or ~/.infrencex/connectors.json.";
    const id = String(input.identifier);
    const query = `query($id: String!) { issue(id: $id) { identifier title description state { name } assignee { name } team { key } updatedAt url } }`;
    const result = await jsonFetch("https://api.linear.app/graphql", {
      method: "POST",
      headers: { Authorization: key, "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables: { id } }),
      timeoutMs: 15_000,
    });
    if (result.status >= 400) return `linear_issue_view: HTTP ${result.status}\n${result.text.slice(0, 2000)}`;
    const issue = result.body?.data?.issue;
    if (!issue) return `linear_issue_view: issue ${id} not found.`;
    return [
      `${issue.identifier} · ${issue.title}`,
      `state: ${issue.state?.name ?? "?"}  ·  assignee: ${issue.assignee?.name ?? "(unassigned)"}  ·  team: ${issue.team?.key ?? "?"}`,
      `updated: ${issue.updatedAt}`,
      `url: ${issue.url}`,
      "",
      issue.description ?? "(no description)",
    ].join("\n");
  },
};

export const jiraIssueTool: ToolModule = {
  name: "jira_issue_view",
  description:
    "Fetch a Jira issue (PROJ-1234) including summary, status and description. Reads JIRA_BASE_URL + JIRA_EMAIL + JIRA_API_TOKEN env (or ~/.infrencex/connectors.json::jira).",
  schema: {
    type: "object",
    required: ["key"],
    properties: { key: { type: "string", description: "e.g. PROJ-1234" } },
  },
  async run(input) {
    const auth = await readConnectorAuth();
    const base = process.env.JIRA_BASE_URL || auth.jira?.base_url;
    const email = process.env.JIRA_EMAIL || auth.jira?.email;
    const token = process.env.JIRA_API_TOKEN || auth.jira?.api_token;
    if (!base || !email || !token) {
      return "jira_issue_view: not configured. Set JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN.";
    }
    const issueKey = String(input.key);
    const url = `${base.replace(/\/$/, "")}/rest/api/3/issue/${encodeURIComponent(issueKey)}`;
    const result = await jsonFetch(url, {
      headers: {
        Authorization: "Basic " + Buffer.from(`${email}:${token}`).toString("base64"),
        Accept: "application/json",
      },
      timeoutMs: 15_000,
    });
    if (result.status >= 400) return `jira_issue_view: HTTP ${result.status}\n${result.text.slice(0, 2000)}`;
    const fields = result.body?.fields ?? {};
    return [
      `${issueKey} · ${fields.summary ?? ""}`,
      `status: ${fields.status?.name ?? "?"}  ·  assignee: ${fields.assignee?.displayName ?? "(unassigned)"}`,
      `created: ${fields.created}  ·  updated: ${fields.updated}`,
      "",
      typeof fields.description === "string" ? fields.description : JSON.stringify(fields.description ?? {}, null, 2).slice(0, 4000),
    ].join("\n");
  },
};

export const slackPostTool: ToolModule = {
  name: "slack_post",
  description:
    "Post a message to a Slack channel via chat.postMessage. Reads SLACK_BOT_TOKEN env (or ~/.infrencex/connectors.json::slack.bot_token). Channel can be #name or ID.",
  schema: {
    type: "object",
    required: ["channel", "text"],
    properties: {
      channel: { type: "string" },
      text: { type: "string" },
    },
  },
  async run(input) {
    const auth = await readConnectorAuth();
    const token = process.env.SLACK_BOT_TOKEN || auth.slack?.bot_token;
    if (!token) return "slack_post: SLACK_BOT_TOKEN not set.";
    const result = await jsonFetch("https://slack.com/api/chat.postMessage", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ channel: String(input.channel), text: String(input.text) }),
      timeoutMs: 15_000,
    });
    if (result.status >= 400) return `slack_post: HTTP ${result.status}\n${result.text.slice(0, 1000)}`;
    if (result.body?.ok === false) return `slack_post: Slack error: ${result.body?.error}`;
    return `Posted to ${input.channel} (ts=${result.body?.ts ?? "?"}).`;
  },
};

export const httpFetchTool: ToolModule = {
  name: "http_fetch",
  description:
    "Generic HTTP fetch for read-only API calls (logs, monitoring, deploy status). Returns status + (truncated) body. Always GET — POST/PUT require run_command + explicit approval.",
  schema: {
    type: "object",
    required: ["url"],
    properties: {
      url: { type: "string" },
      headers: { type: "object" },
      timeout_ms: { type: "integer" },
    },
  },
  async run(input) {
    const headers: Record<string, string> = {};
    if (input.headers && typeof input.headers === "object") {
      for (const [k, v] of Object.entries(input.headers as Record<string, unknown>)) headers[k] = String(v);
    }
    const result = await jsonFetch(String(input.url), {
      method: "GET",
      headers,
      timeoutMs: Number(input.timeout_ms ?? 15_000),
    });
    return [
      `GET ${input.url} → HTTP ${result.status}`,
      result.text.slice(0, 8000),
    ].join("\n");
  },
};

export const dbQueryTool: ToolModule = {
  name: "db_query",
  description:
    "Run a read-only SQL query against POSTGRES_URL (or ~/.infrencex/connectors.json::postgres.url) via `psql -c`. Refuses DDL/DML. Requires `psql` on PATH.",
  schema: {
    type: "object",
    required: ["sql"],
    properties: { sql: { type: "string" } },
  },
  async run(input) {
    const auth = await readConnectorAuth();
    const url = process.env.POSTGRES_URL || auth.postgres?.url;
    if (!url) return "db_query: POSTGRES_URL not set.";
    const sql = String(input.sql).trim();
    if (!/^(select|with|explain|show)\b/i.test(sql)) {
      return "db_query: refused — only SELECT/WITH/EXPLAIN/SHOW are allowed. Use run_command for DDL/DML and approve interactively.";
    }
    const { spawn } = await import("node:child_process");
    return await new Promise<string>((resolve) => {
      const child = spawn("psql", [url, "-c", sql, "-A", "-F", "\t"], { stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
      child.stdout.on("data", (chunk) => (stdout += chunk.toString()));
      child.stderr.on("data", (chunk) => (stderr += chunk.toString()));
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code !== 0) resolve(`db_query: psql exited ${code}\n${stderr.slice(0, 2000)}`);
        else resolve(stdout.slice(0, 16_000) || "(no rows)");
      });
      child.on("error", (error) => {
        clearTimeout(timer);
        resolve(`db_query: psql not found or failed to start: ${error.message}`);
      });
    });
  },
};
