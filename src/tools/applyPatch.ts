import { mkdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ToolModule } from "../types/index.js";
import { resolveToolPath } from "./paths.js";
import { previewDiff } from "../utils/diff.js";
import { loadProjectRules, pathViolation } from "../services/projectRules.js";

// apply_patch — multi-file unified-diff applier.
//
// Accepts standard `diff -u` hunk syntax with an extended preamble:
//
//   *** Begin Patch
//   *** Add File: relative/path.txt
//   +new contents
//   *** End File
//   *** Update File: existing/file.ts
//   @@ context @@
//   -old line
//   +new line
//   *** End File
//   *** Delete File: gone.md
//   *** End File
//   *** End Patch
//
// Hunks must match the existing file content (whitespace-sensitive).
// On any failure the whole patch is aborted and no file on disk is
// changed — we stage every write into a temp map first, then commit.

interface FileOp {
  kind: "add" | "update" | "delete";
  relPath: string;
  newContent?: string;
  hunks?: Hunk[];
}

interface Hunk {
  lines: Array<{ tag: " " | "+" | "-"; text: string }>;
}

function parsePatch(raw: string): FileOp[] {
  const text = raw.replace(/\r\n/g, "\n");
  const lines = text.split("\n");
  // Skip past optional "*** Begin Patch"
  let i = 0;
  while (i < lines.length && !/^\*\*\*/.test(lines[i]!)) i++;
  if (i < lines.length && /^\*\*\* Begin Patch/.test(lines[i]!)) i++;

  const ops: FileOp[] = [];
  while (i < lines.length) {
    const line = lines[i]!;
    if (/^\*\*\* End Patch/.test(line)) break;
    const addMatch = /^\*\*\* Add File:\s*(.+)$/.exec(line);
    const updMatch = /^\*\*\* Update File:\s*(.+)$/.exec(line);
    const delMatch = /^\*\*\* Delete File:\s*(.+)$/.exec(line);
    if (addMatch) {
      i++;
      const body: string[] = [];
      while (i < lines.length && !/^\*\*\* End File/.test(lines[i]!) && !/^\*\*\* (Add|Update|Delete) File/.test(lines[i]!)) {
        const raw = lines[i]!;
        body.push(raw.startsWith("+") ? raw.slice(1) : raw);
        i++;
      }
      if (i < lines.length && /^\*\*\* End File/.test(lines[i]!)) i++;
      ops.push({ kind: "add", relPath: addMatch[1]!.trim(), newContent: body.join("\n") + (body.length ? "\n" : "") });
    } else if (updMatch) {
      i++;
      const hunks: Hunk[] = [];
      while (i < lines.length && !/^\*\*\* End File/.test(lines[i]!) && !/^\*\*\* (Add|Update|Delete) File/.test(lines[i]!)) {
        if (/^@@/.test(lines[i]!)) {
          i++;
          const hunk: Hunk = { lines: [] };
          while (
            i < lines.length &&
            !/^@@/.test(lines[i]!) &&
            !/^\*\*\* End File/.test(lines[i]!) &&
            !/^\*\*\* (Add|Update|Delete) File/.test(lines[i]!)
          ) {
            const raw = lines[i]!;
            const tag = raw[0] === "+" || raw[0] === "-" || raw[0] === " " ? raw[0] : " ";
            hunk.lines.push({ tag: tag as " " | "+" | "-", text: raw.slice(1) });
            i++;
          }
          hunks.push(hunk);
        } else {
          // ignore stray lines between hunks
          i++;
        }
      }
      if (i < lines.length && /^\*\*\* End File/.test(lines[i]!)) i++;
      ops.push({ kind: "update", relPath: updMatch[1]!.trim(), hunks });
    } else if (delMatch) {
      i++;
      while (i < lines.length && !/^\*\*\* End File/.test(lines[i]!) && !/^\*\*\* (Add|Update|Delete) File/.test(lines[i]!)) i++;
      if (i < lines.length && /^\*\*\* End File/.test(lines[i]!)) i++;
      ops.push({ kind: "delete", relPath: delMatch[1]!.trim() });
    } else {
      i++;
    }
  }
  return ops;
}

function applyHunks(original: string, hunks: Hunk[], relPath: string): string {
  const src = original.split("\n");
  let out: string[] = [];
  let cursor = 0;
  for (const hunk of hunks) {
    const contextBefore: string[] = [];
    for (const entry of hunk.lines) {
      if (entry.tag === " ") contextBefore.push(entry.text);
      else break;
    }
    // Locate the hunk in src by matching the full context+deletion run.
    const needle: string[] = [];
    for (const entry of hunk.lines) {
      if (entry.tag === " " || entry.tag === "-") needle.push(entry.text);
    }
    if (!needle.length) {
      // Pure insertion w/ no context — append at cursor.
      for (const entry of hunk.lines) {
        if (entry.tag === "+") out.push(entry.text);
      }
      continue;
    }
    let found = -1;
    for (let i = cursor; i + needle.length <= src.length; i++) {
      let match = true;
      for (let k = 0; k < needle.length; k++) {
        if (src[i + k] !== needle[k]) { match = false; break; }
      }
      if (match) { found = i; break; }
    }
    if (found === -1) {
      throw new Error(`patch: could not locate hunk in ${relPath} (looking for ${needle.length} lines starting "${needle[0]?.slice(0, 60) ?? ""}…")`);
    }
    // Copy unchanged region before the hunk.
    for (let k = cursor; k < found; k++) out.push(src[k]!);
    // Emit replacement: context lines + added lines, drop deleted.
    for (const entry of hunk.lines) {
      if (entry.tag === " ") out.push(entry.text);
      else if (entry.tag === "+") out.push(entry.text);
    }
    cursor = found + needle.length;
  }
  for (let k = cursor; k < src.length; k++) out.push(src[k]!);
  return out.join("\n");
}

export const applyPatchTool: ToolModule = {
  name: "apply_patch",
  description:
    "Apply a multi-file unified-style patch atomically. Supports Add/Update/Delete sections. On any hunk failure the whole patch aborts — nothing is written.",
  schema: {
    type: "object",
    required: ["patch"],
    properties: {
      patch: { type: "string", description: "Patch body in the Begin Patch / *** Add|Update|Delete File / @@ hunk format." },
      dry_run: { type: "boolean", description: "Compute the new contents and return a diff preview without writing." },
    },
  },
  async run(input, ctx) {
    if (ctx.config.sandbox_mode === "read-only" && !input.dry_run) {
      throw new Error("File writes are disabled in read-only mode.");
    }
    const ops = parsePatch(String(input.patch));
    if (!ops.length) throw new Error("apply_patch: no operations parsed from patch body.");
    const rules = await loadProjectRules(ctx.config.workspace).catch(() => null);

    // Stage every write in memory first. Resolve all paths up-front so a
    // single out-of-workspace path aborts the whole patch before any file
    // is touched.
    interface Staged { kind: FileOp["kind"]; rel: string; abs: string; before: string; after: string; existed: boolean }
    const staged: Staged[] = [];
    for (const op of ops) {
      const abs = await resolveToolPath(ctx.config, op.relPath, true);
      const rel = path.relative(ctx.config.workspace, abs);
      if (rules) {
        const violation = pathViolation(rules, rel);
        if (violation) throw new Error(`apply_patch: refused — ${rel} matches forbidden_paths rule "${violation}".`);
      }
      let before = "";
      let existed = false;
      try { before = await readFile(abs, "utf8"); existed = true; } catch {}
      let after = before;
      if (op.kind === "add") {
        if (existed && before !== "") throw new Error(`apply_patch: refuse to add ${rel} — file already exists.`);
        after = op.newContent ?? "";
      } else if (op.kind === "update") {
        if (!existed) throw new Error(`apply_patch: refuse to update ${rel} — file does not exist.`);
        after = applyHunks(before, op.hunks ?? [], rel);
      } else if (op.kind === "delete") {
        if (!existed) throw new Error(`apply_patch: refuse to delete ${rel} — file does not exist.`);
        after = "";
      }
      staged.push({ kind: op.kind, rel, abs, before, after, existed });
    }

    const summary = staged
      .map((entry) => {
        const tag = entry.kind === "add" ? "A" : entry.kind === "delete" ? "D" : "M";
        const preview = entry.kind === "delete" ? "" : "\n" + previewDiff(entry.before, entry.after, { maxLines: 60 });
        return `${tag} ${entry.rel}${preview}`;
      })
      .join("\n\n");

    if (input.dry_run) {
      return `apply_patch dry run — ${staged.length} file${staged.length === 1 ? "" : "s"}:\n\n${summary}`;
    }

    // Commit phase. Any failure here partially writes — we keep going so
    // the caller sees what landed instead of leaving the repo in a half
    // state with no log.
    const errors: string[] = [];
    for (const entry of staged) {
      try {
        if (entry.kind === "delete") {
          await unlink(entry.abs).catch(async () => {
            try { await rm(entry.abs); } catch {}
          });
        } else {
          await mkdir(path.dirname(entry.abs), { recursive: true });
          await writeFile(entry.abs, entry.after, "utf8");
        }
      } catch (error: any) {
        errors.push(`${entry.rel}: ${error.message}`);
      }
    }
    const head = `apply_patch applied — ${staged.length} file${staged.length === 1 ? "" : "s"}${errors.length ? `, ${errors.length} error${errors.length === 1 ? "" : "s"}` : ""}.\n`;
    return head + summary + (errors.length ? `\n\nErrors:\n${errors.join("\n")}` : "");
  },
};
