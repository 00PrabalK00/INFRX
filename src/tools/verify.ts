import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Config, ToolModule } from "../types/index.js";
import { sandboxedCommand } from "../services/sandbox.js";

// Verification tools — typecheck / test / lint / build runners that
// auto-detect the project's tooling. The agent should reach for these
// rather than guessing `npm test` because the project might be pnpm,
// yarn, deno, cargo, pytest, go test, etc.
//
// All four wrap the sandboxedCommand path so the workspace sandbox
// mode + approval policy still apply.

interface ProjectKind {
  hasNode: boolean;
  hasPnpm: boolean;
  hasYarn: boolean;
  hasBun: boolean;
  hasDeno: boolean;
  hasCargo: boolean;
  hasGoMod: boolean;
  hasPyProject: boolean;
  hasRequirements: boolean;
  pkg?: any;
}

async function detect(workspace: string): Promise<ProjectKind> {
  const get = async (file: string) => readFile(path.join(workspace, file), "utf8").catch(() => null);
  const [pkgRaw, pnpm, yarnLock, bunLock, deno, cargo, goMod, pyproject, requirements] = await Promise.all([
    get("package.json"),
    get("pnpm-lock.yaml"),
    get("yarn.lock"),
    get("bun.lockb"),
    get("deno.json"),
    get("Cargo.toml"),
    get("go.mod"),
    get("pyproject.toml"),
    get("requirements.txt"),
  ]);
  return {
    hasNode: pkgRaw !== null,
    hasPnpm: pnpm !== null,
    hasYarn: yarnLock !== null,
    hasBun: bunLock !== null,
    hasDeno: deno !== null,
    hasCargo: cargo !== null,
    hasGoMod: goMod !== null,
    hasPyProject: pyproject !== null,
    hasRequirements: requirements !== null,
    pkg: pkgRaw ? safeJson(pkgRaw) : undefined,
  };
}

function safeJson(text: string): any {
  try { return JSON.parse(text); } catch { return undefined; }
}

function nodeRunner(kind: ProjectKind): string {
  if (kind.hasBun) return "bun run";
  if (kind.hasPnpm) return "pnpm run";
  if (kind.hasYarn) return "yarn run";
  return "npm run";
}

function pickScript(pkg: any, candidates: string[]): string | null {
  if (!pkg?.scripts) return null;
  for (const candidate of candidates) {
    if (typeof pkg.scripts[candidate] === "string") return candidate;
  }
  return null;
}

async function dispatchVerify(
  ctx: { config: Config },
  job: "typecheck" | "test" | "lint" | "build",
  override?: string,
  timeoutMs?: number,
): Promise<string> {
  const config = ctx.config;
  const timeout = Math.min(600_000, Math.max(5_000, Number(timeoutMs ?? 300_000)));
  let command = override?.trim();
  let chosenFrom = "override";
  if (!command) {
    const kind = await detect(config.workspace);
    const runner = nodeRunner(kind);
    const npmExec = kind.hasBun ? "bunx" : kind.hasPnpm ? "pnpm exec" : kind.hasYarn ? "yarn dlx" : "npx";

    if (kind.hasNode) {
      const map: Record<typeof job, string[]> = {
        typecheck: ["typecheck", "type-check", "tsc", "check-types"],
        test:      ["test", "test:ci", "vitest", "jest"],
        lint:      ["lint", "lint:ci", "eslint"],
        build:     ["build", "compile"],
      };
      const script = pickScript(kind.pkg, map[job]);
      if (script) {
        command = `${runner} ${script}`;
        chosenFrom = `package.json scripts.${script}`;
      } else if (job === "typecheck") {
        command = `${npmExec} tsc --noEmit`;
        chosenFrom = "fallback tsc --noEmit";
      } else if (job === "test") {
        command = `${npmExec} vitest run`;
        chosenFrom = "fallback vitest run";
      } else if (job === "lint") {
        command = `${npmExec} eslint .`;
        chosenFrom = "fallback eslint .";
      } else if (job === "build") {
        command = `${runner} build`;
        chosenFrom = "fallback runner build";
      }
    } else if (kind.hasDeno) {
      command = job === "typecheck" ? "deno check **/*.ts"
        : job === "test" ? "deno test -A"
        : job === "lint" ? "deno lint"
        : "deno task build";
      chosenFrom = "deno";
    } else if (kind.hasCargo) {
      command = job === "typecheck" ? "cargo check"
        : job === "test" ? "cargo test"
        : job === "lint" ? "cargo clippy --all-targets -- -D warnings"
        : "cargo build";
      chosenFrom = "cargo";
    } else if (kind.hasGoMod) {
      command = job === "typecheck" ? "go vet ./..."
        : job === "test" ? "go test ./..."
        : job === "lint" ? "golangci-lint run ./..."
        : "go build ./...";
      chosenFrom = "go";
    } else if (kind.hasPyProject || kind.hasRequirements) {
      command = job === "typecheck" ? "mypy ."
        : job === "test" ? "pytest -q"
        : job === "lint" ? "ruff check ."
        : "python -m build";
      chosenFrom = "python";
    } else {
      throw new Error(`verify_${job}: cannot detect project type. Pass {"command": "..."} explicitly.`);
    }
  }
  const banner = `$ ${command}   (resolver: ${chosenFrom})\n`;
  const output = await sandboxedCommand(config, command!, timeout, false);
  return banner + output;
}

export const verifyTypecheckTool: ToolModule = {
  name: "verify_typecheck",
  description: "Run the project's type checker. Auto-detects from package.json scripts / tsconfig / Cargo / go.mod / pyproject. Use after editing typed code.",
  schema: {
    type: "object",
    properties: {
      command: { type: "string", description: "Override command (skip autodetect)." },
      timeout_ms: { type: "integer", minimum: 5000, maximum: 600000 },
    },
  },
  async run(input, ctx) {
    return dispatchVerify(ctx, "typecheck", input.command ? String(input.command) : undefined, input.timeout_ms);
  },
};

export const verifyTestTool: ToolModule = {
  name: "verify_test",
  description: "Run the project's test suite. Auto-detects vitest / jest / pytest / cargo test / go test. Use to prove a fix instead of trusting the model.",
  schema: {
    type: "object",
    properties: {
      command: { type: "string" },
      timeout_ms: { type: "integer", minimum: 5000, maximum: 600000 },
    },
  },
  async run(input, ctx) {
    return dispatchVerify(ctx, "test", input.command ? String(input.command) : undefined, input.timeout_ms);
  },
};

export const verifyLintTool: ToolModule = {
  name: "verify_lint",
  description: "Run the project's linter (eslint / clippy / golangci / ruff / etc).",
  schema: {
    type: "object",
    properties: {
      command: { type: "string" },
      timeout_ms: { type: "integer", minimum: 5000, maximum: 600000 },
    },
  },
  async run(input, ctx) {
    return dispatchVerify(ctx, "lint", input.command ? String(input.command) : undefined, input.timeout_ms);
  },
};

export const verifyAllTool: ToolModule = {
  name: "verify_all",
  description:
    "Run typecheck → test → lint → build in order and report which stages passed. Stops on first hard failure unless continue_on_fail is true. Use as a final pre-commit gate so the goal's win condition (repo proves the change) is met.",
  schema: {
    type: "object",
    properties: {
      continue_on_fail: { type: "boolean" },
      skip: {
        type: "array",
        items: { type: "string", enum: ["typecheck", "test", "lint", "build"] },
        description: "Stages to skip (e.g. ['lint'] if the project has no linter).",
      },
      timeout_ms: { type: "integer", minimum: 5000, maximum: 600000 },
    },
  },
  async run(input, ctx) {
    const skip = new Set<string>(Array.isArray(input.skip) ? input.skip.map(String) : []);
    const stages: Array<"typecheck" | "test" | "lint" | "build"> = ["typecheck", "test", "lint", "build"];
    const lines: string[] = [];
    let hadHardFailure = false;
    for (const stage of stages) {
      if (skip.has(stage)) {
        lines.push(`\n── ${stage.toUpperCase()} ── skipped`);
        continue;
      }
      lines.push(`\n── ${stage.toUpperCase()} ──`);
      try {
        const output = await dispatchVerify(ctx, stage, undefined, input.timeout_ms);
        lines.push(output.slice(0, 12_000));
        lines.push(`✓ ${stage} ok`);
      } catch (error: any) {
        lines.push(`✗ ${stage} failed: ${error.message}`);
        hadHardFailure = true;
        if (!input.continue_on_fail) {
          lines.push(`\n(stopped — pass continue_on_fail=true to run remaining stages)`);
          break;
        }
      }
    }
    lines.unshift(hadHardFailure ? "verify_all: FAIL" : "verify_all: PASS");
    return lines.join("\n");
  },
};

export const verifyBuildTool: ToolModule = {
  name: "verify_build",
  description: "Run the project's build/compile. Auto-detects npm/pnpm/yarn/bun scripts, cargo build, go build, etc.",
  schema: {
    type: "object",
    properties: {
      command: { type: "string" },
      timeout_ms: { type: "integer", minimum: 5000, maximum: 600000 },
    },
  },
  async run(input, ctx) {
    return dispatchVerify(ctx, "build", input.command ? String(input.command) : undefined, input.timeout_ms);
  },
};
