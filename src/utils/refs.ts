// Expand @file references in user prompts. Opencode-style.
//
// Example:
//   "fix the bug in @src/index.ts and @lib/util.ts"
//
// becomes (per file, inlined at the end of the prompt):
//
//   --- attached: src/index.ts ---
//   <contents>
//   --- end ---
//
// Path safety: resolveToolPath enforces workspace containment unless
// the sandbox is in danger-full-access mode. Files larger than
// MAX_BYTES are truncated with a marker so the model knows.

import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { Config } from "../types/index.js";
import { resolveToolPath } from "../tools/paths.js";

const MAX_BYTES = 64 * 1024;
const MAX_REFS = 12;
// `@` followed by path chars. Stops at whitespace or punctuation that
// is not part of typical filenames. Avoid eating an email by requiring
// the next char to NOT match local-part chars after the path.
const REF_PATTERN = /(^|\s)@([A-Za-z0-9_./\-]+)/g;

export interface ExpandedRef {
  ref: string;
  resolvedPath: string;
  ok: boolean;
  reason?: string;
  body?: string;
  truncated?: boolean;
  bytes?: number;
}

export async function expandRefs(prompt: string, config: Config): Promise<{ prompt: string; refs: ExpandedRef[] }> {
  const matches: string[] = [];
  const seen = new Set<string>();
  for (const m of prompt.matchAll(REF_PATTERN)) {
    const ref = m[2]!;
    if (!seen.has(ref)) { seen.add(ref); matches.push(ref); }
    if (matches.length >= MAX_REFS) break;
  }
  if (matches.length === 0) return { prompt, refs: [] };

  const refs: ExpandedRef[] = [];
  for (const ref of matches) {
    refs.push(await loadOne(ref, config));
  }

  const sections = refs
    .map((r) =>
      r.ok
        ? `--- attached: ${r.ref} ---\n${r.body ?? ""}${r.truncated ? "\n[truncated]" : ""}\n--- end ---`
        : `--- attached: ${r.ref} ---\n[unreadable: ${r.reason}]\n--- end ---`,
    )
    .join("\n\n");

  return { prompt: `${prompt}\n\n${sections}`, refs };
}

async function loadOne(ref: string, config: Config): Promise<ExpandedRef> {
  let resolved: string;
  try {
    resolved = await resolveToolPath(config, ref, false);
  } catch (err) {
    return { ref, resolvedPath: ref, ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
  try {
    const info = await stat(resolved);
    if (info.isDirectory()) {
      return { ref, resolvedPath: resolved, ok: false, reason: "is a directory; @<dir> not supported (use list_files tool)" };
    }
    if (!info.isFile()) {
      return { ref, resolvedPath: resolved, ok: false, reason: "not a regular file" };
    }
    const buf = await readFile(resolved);
    const truncated = buf.length > MAX_BYTES;
    const body = truncated ? buf.subarray(0, MAX_BYTES).toString("utf8") : buf.toString("utf8");
    return { ref, resolvedPath: resolved, ok: true, body, truncated, bytes: buf.length };
  } catch (err) {
    return { ref, resolvedPath: resolved, ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

export function relativeTo(workspace: string, full: string) {
  return path.relative(workspace, full) || ".";
}
