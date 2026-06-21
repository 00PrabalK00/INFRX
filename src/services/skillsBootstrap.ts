import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// Bundle + auto-download the default skill library so every InfrenceX CLI
// install has caveman / graphify / gitnexus / karpathy skills available
// without the user staging them by hand. Idempotent on every boot:
//
//   - The three built-in skills (caveman, graphify, gitnexus) are written
//     from inline strings the first time they are missing.
//   - The Karpathy skill pack is fetched best-effort from the public
//     `multica-ai/andrej-karpathy-skills` GitHub repository. Failure is
//     silent — offline boots still get the built-in trio.
//
// All skills land under ~/.infrencex/skills/. The existing skills loader
// (skills/loader.ts) picks them up from there automatically.

const SKILLS_ROOT = path.join(os.homedir(), ".infrencex", "skills");
const KARPATHY_DIR = path.join(SKILLS_ROOT, "karpathy");
const STAMP_FILE = path.join(SKILLS_ROOT, ".bootstrap.json");
const KARPATHY_REPO = "multica-ai/andrej-karpathy-skills";

interface BuiltinSkill {
  name: string;
  body: string;
}

const BUILTIN_SKILLS: BuiltinSkill[] = [
  {
    name: "code-review",
    body: `# code-review
Review the current diff (staged + unstaged) and report correctness bugs, security issues, regressions and obvious simplifications.

## How to run
1. Run git_diff (unstaged) and git_diff {"staged": true}.
2. For each modified file, repo_dependencies + read_file to load callers/callees.
3. Run verify_typecheck, verify_lint and verify_test (skip stages that don't apply).
4. Emit findings as: \`path:line  severity  problem. suggested fix.\`
5. Skip stylistic nits unless they change meaning.

## Severity ladder
- blocker  : will break prod or corrupt data
- major    : likely bug, missing test coverage on a risky path
- minor    : nit that still has signal

## Exit
End with PASS / FAIL / NEEDS-CHANGES + one-line rationale.
`,
  },
  {
    name: "debug",
    body: `# debug
Investigate an error, form hypotheses, and validate the fix.

## How to run
1. Capture the failing command or error. Reproduce with task_env_exec.
2. Pull the stack trace + nearby logs (read_file, search_files, http_fetch on a log endpoint if connected).
3. List 2-3 hypotheses ranked by likelihood. State what evidence would confirm each.
4. For the top hypothesis: read the suspect file(s) end-to-end, then patch via apply_patch or ast_replace_function_body.
5. Verify with verify_test (or the smallest repro). Record verification via task_update.
6. If failure persists, return to step 3 with the new evidence — never trust a single hypothesis.
`,
  },
  {
    name: "run-app",
    body: `# run-app
Start the project's app and verify it actually launches.

## How to run
1. Detect the runner (package.json scripts, Cargo.toml, go.mod, …).
2. Pick the dev entrypoint: \`npm run dev\`, \`pnpm dev\`, \`bun dev\`, \`cargo run\`, …
3. Launch via run_command with a moderate timeout. Capture the first 60 seconds of stdout/stderr.
4. If the app exposes an HTTP port, browser_check it. Report title, console errors, page errors.
5. If the app is a CLI, run the standard smoke command (e.g. \`--help\`).
6. Stop the process cleanly. Report PASS/FAIL with the captured evidence.
`,
  },
  {
    name: "verify",
    body: `# verify
Confirm a change works through the project's own checks.

## How to run
1. verify_all { continue_on_fail: true } — sweep typecheck/test/lint/build.
2. For frontend changes also run browser_check on the dev URL.
3. For backend changes, http_fetch the canonical health endpoint.
4. Record every result via task_update kind="verification".
5. The win condition is the repo proving the change. Do not declare success without a passing verification.
`,
  },
  {
    name: "simplify",
    body: `# simplify
Refactor for clarity without behavior change.

## How to run
1. semantic_search the target concept; load the smallest enclosing module.
2. Make changes via ast_rename_symbol / ast_replace_function_body / apply_patch (minimal diffs).
3. Run verify_test after every cluster of related edits. Roll back via checkpoint_rewind if a test that previously passed now fails.
4. Output: a short bullet list of what got simpler and why.
`,
  },
  {
    name: "onboarding",
    body: `# onboarding
Produce a ramp-up guide for a new engineer joining this repo.

## How to run
1. repo_recent_edits + git_log to identify the active areas of code.
2. read_file on AGENTS.md / CLAUDE.md / README — distill the team conventions.
3. repo_symbols to enumerate the top-level modules and what each is for.
4. Identify the canonical test, build and run commands (use verify autodetect output).
5. Produce a single markdown document with: how to set up, where to start reading, the riskiest areas, the team's coding style, and the verification rituals.
`,
  },
  {
    name: "release-notes",
    body: `# release-notes
Turn recent commits into user-facing release notes.

## How to run
1. git_log {"limit": 50} since the last tag (find via git_show / git_log).
2. Group commits by user-visible theme (features / fixes / perf / docs / chore).
3. Drop pure-chore + dependency-bump commits unless they affect behavior.
4. For each kept commit, write one line in plain language oriented at the user, not the developer.
5. Emit the result as markdown with Added / Fixed / Changed / Removed sections.
`,
  },
  {
    name: "caveman",
    body: `# caveman
Ultra-compressed communication mode. Cut token usage ~75% by speaking like a caveman while keeping full technical accuracy.

## When to use
Trigger when the user says "caveman mode", "talk like caveman", "use caveman", "less tokens", "be brief", or invokes /caveman. Also when token efficiency is requested.

## Rules
- Drop articles (a/an/the), filler (just/really/basically/actually/simply), pleasantries (sure/certainly/of course/happy to), hedging.
- Fragments OK. Short synonyms (big not extensive, fix not "implement a solution for").
- Technical terms exact. Code blocks unchanged. Errors quoted exact.
- Pattern: \`[thing] [action] [reason]. [next step].\`

## Levels
- lite: drop only filler/hedging
- full: drop articles + filler + pleasantries (default)
- ultra: maximally compressed fragments

## Auto-clarity exceptions
Drop caveman style for: security warnings, irreversible action confirmations, multi-step sequences where fragment order risks misread, user asks to clarify or repeats question. Resume after clear part done.

## Boundaries
Code/commits/PRs: write normal. "stop caveman" / "normal mode": revert.
`,
  },
  {
    name: "graphify",
    body: `# graphify
Turn any input (code, docs, papers, images, videos) into a persistent knowledge graph with god nodes, community detection, and query/path/explain tools.

## When to use
- Any question about a codebase, its architecture, or file relationships.
- When the user invokes /graphify or asks "how does X connect to Y".
- When \`graphify-out/\` exists in the workspace, treat questions as graphify queries first.

## How to run
1. Detect the workspace root.
2. Scan source files relevant to the question (use repo_symbols, repo_dependencies, search_files).
3. Build / refresh the dependency + symbol graph via the existing codebase index.
4. Answer with explicit edges: "A imports B because …", "X is called from Y at file:line".
5. When the user asks for a path between two symbols/files, follow the import graph and return the chain with file:line citations.

## Outputs
- Node list with kinds.
- Edge list with reason ("imports", "calls", "extends", "implements").
- Optional: community / cluster labels grouped by directory or feature.
`,
  },
  {
    name: "gitnexus",
    body: `# gitnexus
Git-history-aware reasoning. Use commit history, blame, and recent edits to ground recommendations in what the repo actually does and how it got there.

## When to use
- Questions like "why does X work this way", "who last touched this", "what changed in the last week".
- Before suggesting refactors — check git log to avoid undoing recent intentional changes.
- During code review — fetch the related commit subject + author to explain context.

## How to run
1. Use git_log / git_show / git_diff tools.
2. Use repo_recent_edits to surface files the team is actively working on.
3. Cross-reference symbol changes with task_show / audit history if a durable task is open.
4. Cite commits as \`<hash> <author> · <subject>\` so the user can verify.

## Output shape
- Summary of the relevant history.
- Specific commits, files, and lines that prove the point.
- Recommendation that respects (does not silently undo) recent intentional changes.
`,
  },
];

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

async function writeBuiltinSkills(): Promise<string[]> {
  await mkdir(SKILLS_ROOT, { recursive: true, mode: 0o700 });
  const written: string[] = [];
  for (const skill of BUILTIN_SKILLS) {
    const target = path.join(SKILLS_ROOT, `${skill.name}.md`);
    if (await exists(target)) continue;
    await writeFile(target, skill.body, "utf8");
    written.push(skill.name);
  }
  return written;
}

interface GitHubEntry {
  name: string;
  path: string;
  type: string;
  download_url?: string | null;
}

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: { "User-Agent": "infrencex-cli", Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(5_000),
  });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return res.json();
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { "User-Agent": "infrencex-cli" },
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return res.text();
}

async function walkRemote(root: string): Promise<GitHubEntry[]> {
  const out: GitHubEntry[] = [];
  const stack: string[] = [root];
  while (stack.length) {
    const url = stack.pop()!;
    const entries = (await fetchJson(url)) as GitHubEntry[];
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (entry.type === "file") out.push(entry);
      else if (entry.type === "dir") {
        stack.push(`https://api.github.com/repos/${KARPATHY_REPO}/contents/${entry.path}`);
      }
    }
  }
  return out;
}

async function fetchKarpathySkills(): Promise<{ count: number; error?: string }> {
  try {
    const root = `https://api.github.com/repos/${KARPATHY_REPO}/contents`;
    const entries = await walkRemote(root);
    const markdown = entries.filter((entry) =>
      /\.(md|mdc|txt)$/i.test(entry.name) && entry.download_url,
    );
    if (!markdown.length) return { count: 0, error: "no skill files found" };
    await mkdir(KARPATHY_DIR, { recursive: true, mode: 0o700 });
    let count = 0;
    for (const entry of markdown) {
      const localRel = entry.path.replace(/^skills\//i, "");
      const target = path.join(KARPATHY_DIR, localRel);
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      if (await exists(target)) {
        count++;
        continue;
      }
      try {
        const body = await fetchText(entry.download_url!);
        await writeFile(target, body, "utf8");
        count++;
      } catch {
        // skip individual failures — keep going
      }
    }
    return { count };
  } catch (error: any) {
    return { count: 0, error: error.message };
  }
}

interface BootstrapStamp {
  builtins_version: number;
  karpathy_checked_at?: string;
  karpathy_count?: number;
}

const BUILTINS_VERSION = 1;
const KARPATHY_REFRESH_MS = 7 * 24 * 60 * 60 * 1000; // weekly

async function readStamp(): Promise<BootstrapStamp> {
  try {
    const buf = await import("node:fs/promises").then((m) => m.readFile(STAMP_FILE, "utf8"));
    return JSON.parse(buf) as BootstrapStamp;
  } catch {
    return { builtins_version: 0 };
  }
}

async function writeStamp(stamp: BootstrapStamp): Promise<void> {
  await writeFile(STAMP_FILE, JSON.stringify(stamp, null, 2) + "\n", { mode: 0o600 });
}

export interface BootstrapResult {
  builtinsWritten: string[];
  karpathyCount: number;
  karpathyError?: string;
}

export async function bootstrapSkills(opts: { offline?: boolean } = {}): Promise<BootstrapResult> {
  const builtinsWritten = await writeBuiltinSkills();
  const stamp = await readStamp();
  let karpathyCount = stamp.karpathy_count ?? 0;
  let karpathyError: string | undefined;

  const stale =
    !stamp.karpathy_checked_at ||
    Date.now() - new Date(stamp.karpathy_checked_at).getTime() > KARPATHY_REFRESH_MS;

  // Don't refresh from the network unless the cache is missing or stale,
  // and never when the caller asked to stay offline.
  let karpathyDirExists = false;
  try {
    const entries = await readdir(KARPATHY_DIR);
    karpathyDirExists = entries.length > 0;
  } catch {
    /* missing */
  }

  if (!opts.offline && (stale || !karpathyDirExists)) {
    const result = await fetchKarpathySkills();
    karpathyCount = result.count || karpathyCount;
    karpathyError = result.error;
  }

  await writeStamp({
    builtins_version: BUILTINS_VERSION,
    karpathy_checked_at: new Date().toISOString(),
    karpathy_count: karpathyCount,
  });

  return { builtinsWritten, karpathyCount, karpathyError };
}
