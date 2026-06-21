import { spawn } from "node:child_process";
import type { Config, ToolModule } from "../types/index.js";
import { sandboxedCommand } from "../services/sandbox.js";
import { recordApproval } from "../services/taskStore.js";

// Git + PR tools. Reads (status / log / diff) are always allowed.
// Mutating actions (commit, push, branch, PR) follow the workspace's
// approval policy: untrusted → require interactive y/N. The win
// condition in the goal calls for an "approved path to commit or pull
// request", so we keep the prompts explicit and log approvals to the
// task store when a task id is supplied.

async function execCapture(cmd: string, args: string[], cwd: string, timeoutMs = 60_000): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk) => (stderr += chunk.toString()));
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code: typeof code === "number" ? code : -1 });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ stdout, stderr: String(error.message), code: -1 });
    });
  });
}

async function askApproval(
  ctx: { rl?: import("node:readline/promises").Interface; interactive?: boolean; config: Config },
  question: string,
): Promise<boolean> {
  if (ctx.config.approval_policy === "never") return true;
  if (ctx.config.approval_policy === "on-request") return true;
  if (!ctx.interactive || !ctx.rl) return false;
  const answer = await ctx.rl.question(`${question} [y/N] `);
  return /^y(es)?$/i.test(answer.trim());
}

export const gitStatusTool: ToolModule = {
  name: "git_status",
  description: "Show `git status --porcelain` plus current branch. Read-only.",
  schema: { type: "object", properties: {} },
  async run(_input, ctx) {
    const branch = await execCapture("git", ["rev-parse", "--abbrev-ref", "HEAD"], ctx.config.workspace);
    const status = await execCapture("git", ["status", "--porcelain"], ctx.config.workspace);
    if (branch.code !== 0) return `Not a git repository: ${branch.stderr.trim()}`;
    const head = `branch: ${branch.stdout.trim()}\n`;
    return head + (status.stdout.trim() ? status.stdout : "(working tree clean)");
  },
};

export const gitDiffTool: ToolModule = {
  name: "git_diff",
  description: "Show unstaged + staged diff (or scoped to a path). Read-only.",
  schema: {
    type: "object",
    properties: {
      path: { type: "string" },
      staged: { type: "boolean" },
    },
  },
  async run(input, ctx) {
    const args = ["diff", "--no-color", "--stat=200"];
    if (input.staged) args.push("--staged");
    if (input.path) args.push("--", String(input.path));
    const { stdout, stderr, code } = await execCapture("git", args, ctx.config.workspace);
    if (code !== 0) return `git diff failed: ${stderr.trim()}`;
    return stdout || "(no changes)";
  },
};

export const gitLogTool: ToolModule = {
  name: "git_log",
  description: "Show recent commits (subject + author + age). Read-only.",
  schema: {
    type: "object",
    properties: {
      limit: { type: "integer" },
      path: { type: "string" },
    },
  },
  async run(input, ctx) {
    const limit = Math.min(200, Math.max(1, Number(input.limit ?? 20)));
    const args = ["log", `-n`, String(limit), "--pretty=format:%h%x09%an%x09%cr%x09%s"];
    if (input.path) args.push("--", String(input.path));
    const { stdout, stderr, code } = await execCapture("git", args, ctx.config.workspace);
    if (code !== 0) return `git log failed: ${stderr.trim()}`;
    return stdout || "(no commits)";
  },
};

export const gitCommitTool: ToolModule = {
  name: "git_commit",
  description:
    "Stage selected paths (or everything tracked) and create a commit with the given message. Requires user approval unless approval policy is permissive. Never pushes.",
  schema: {
    type: "object",
    required: ["message"],
    properties: {
      message: { type: "string" },
      paths: { type: "array", items: { type: "string" }, description: "Paths to stage. If omitted, `git add -u` is used (tracked changes only)." },
      task_id: { type: "string", description: "If supplied, the approval is logged on this task." },
    },
  },
  async run(input, ctx) {
    if (ctx.config.sandbox_mode === "read-only") throw new Error("git_commit is disabled in read-only mode.");
    const message = String(input.message).trim();
    if (!message) throw new Error("git_commit: empty message.");
    const paths = Array.isArray(input.paths) ? input.paths.map(String) : [];
    const what = paths.length ? paths.join(", ") : "all tracked changes (git add -u)";
    if (!(await askApproval(ctx, `Allow git commit of ${what} with message: "${message.slice(0, 80)}"?`))) {
      throw new Error("User denied git commit.");
    }
    if (input.task_id) await recordApproval(String(input.task_id), "git_commit", message.slice(0, 200));
    if (paths.length) {
      const add = await execCapture("git", ["add", ...paths], ctx.config.workspace);
      if (add.code !== 0) return `git add failed: ${add.stderr.trim()}`;
    } else {
      const add = await execCapture("git", ["add", "-u"], ctx.config.workspace);
      if (add.code !== 0) return `git add -u failed: ${add.stderr.trim()}`;
    }
    const commit = await execCapture("git", ["commit", "-m", message], ctx.config.workspace);
    if (commit.code !== 0) return `git commit failed: ${commit.stderr.trim() || commit.stdout.trim()}`;
    return commit.stdout.trim() || "Commit created.";
  },
};

export const gitPushTool: ToolModule = {
  name: "git_push",
  description:
    "Push the current branch to its tracked remote. Always requires explicit user approval. Refuses --force flags.",
  schema: {
    type: "object",
    properties: {
      remote: { type: "string" },
      branch: { type: "string" },
      task_id: { type: "string" },
    },
  },
  async run(input, ctx) {
    if (ctx.config.sandbox_mode === "read-only") throw new Error("git_push disabled in read-only mode.");
    const remote = input.remote ? String(input.remote) : "origin";
    const branchEntry = input.branch
      ? String(input.branch)
      : (await execCapture("git", ["rev-parse", "--abbrev-ref", "HEAD"], ctx.config.workspace)).stdout.trim();
    if (!branchEntry || branchEntry === "HEAD") throw new Error("git_push: unable to resolve current branch (detached HEAD?).");
    // Always confirm — push is observable beyond local env.
    const confirmed = ctx.interactive && ctx.rl
      ? /^y(es)?$/i.test((await ctx.rl.question(`Push ${branchEntry} to ${remote}? [y/N] `)).trim())
      : ctx.config.approval_policy === "never";
    if (!confirmed) throw new Error("User denied git push.");
    if (input.task_id) await recordApproval(String(input.task_id), "git_push", `${remote}/${branchEntry}`);
    const { stdout, stderr, code } = await execCapture("git", ["push", remote, branchEntry], ctx.config.workspace, 120_000);
    if (code !== 0) return `git push failed: ${stderr.trim() || stdout.trim()}`;
    return stdout.trim() + (stderr.trim() ? `\n${stderr.trim()}` : "");
  },
};

export const githubPrTool: ToolModule = {
  name: "github_open_pr",
  description:
    "Open a GitHub pull request from the current branch via the `gh` CLI. Requires `gh` to be authenticated. Always asks for approval before creating.",
  schema: {
    type: "object",
    required: ["title"],
    properties: {
      title: { type: "string" },
      body: { type: "string" },
      base: { type: "string", description: "Base branch (default: repo default)." },
      draft: { type: "boolean" },
      task_id: { type: "string" },
    },
  },
  async run(input, ctx) {
    if (ctx.config.sandbox_mode === "read-only") throw new Error("github_open_pr disabled in read-only mode.");
    const title = String(input.title).trim();
    if (!title) throw new Error("github_open_pr: empty title.");
    const probe = await execCapture("gh", ["auth", "status"], ctx.config.workspace);
    if (probe.code !== 0) {
      return `gh CLI not authenticated or not installed. Run \`gh auth login\` first.\n${probe.stderr.trim()}`;
    }
    const confirmed = ctx.interactive && ctx.rl
      ? /^y(es)?$/i.test((await ctx.rl.question(`Open PR "${title.slice(0, 80)}"? [y/N] `)).trim())
      : ctx.config.approval_policy === "never";
    if (!confirmed) throw new Error("User denied PR creation.");
    if (input.task_id) await recordApproval(String(input.task_id), "github_open_pr", title.slice(0, 200));
    const args = ["pr", "create", "--title", title];
    if (input.body) args.push("--body", String(input.body));
    if (input.base) args.push("--base", String(input.base));
    if (input.draft) args.push("--draft");
    const { stdout, stderr, code } = await execCapture("gh", args, ctx.config.workspace, 120_000);
    if (code !== 0) return `gh pr create failed: ${stderr.trim() || stdout.trim()}`;
    return stdout.trim();
  },
};

export const githubIssueViewTool: ToolModule = {
  name: "github_issue_view",
  description: "Read a GitHub issue (number or URL) including body and recent comments. Uses `gh issue view --comments`.",
  schema: {
    type: "object",
    required: ["issue"],
    properties: { issue: { type: "string" } },
  },
  async run(input, ctx) {
    const probe = await execCapture("gh", ["auth", "status"], ctx.config.workspace);
    if (probe.code !== 0) return `gh CLI not authenticated. Run \`gh auth login\`.`;
    const { stdout, stderr, code } = await execCapture(
      "gh",
      ["issue", "view", String(input.issue), "--comments"],
      ctx.config.workspace,
      60_000,
    );
    if (code !== 0) return `gh issue view failed: ${stderr.trim() || stdout.trim()}`;
    return stdout.trim();
  },
};

// Light wrapper around sandboxedCommand for arbitrary read-only git
// invocations (blame, show, etc) without going through the generic
// run_command approval flow.
export const gitShowTool: ToolModule = {
  name: "git_show",
  description: "Show a specific commit (`git show <ref>`). Read-only.",
  schema: {
    type: "object",
    required: ["ref"],
    properties: { ref: { type: "string" } },
  },
  async run(input, ctx) {
    return sandboxedCommand(ctx.config, `git show --stat=200 ${JSON.stringify(String(input.ref))}`, 60_000, false);
  },
};
