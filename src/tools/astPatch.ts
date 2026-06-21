import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ToolModule } from "../types/index.js";
import { resolveToolPath } from "./paths.js";
import { findMatchingClose, isExcludedKind, lex, type Token } from "../utils/jsLexer.js";
import { previewDiff } from "../utils/diff.js";
import { loadProjectRules, pathViolation } from "../services/projectRules.js";

// AST-aware patches for JS / TS.
//
// "AST-aware" here means we lex with full string/comment/regex/template
// awareness so we never edit inside literals, and we walk top-level
// braces with depth tracking so we find function bodies correctly.
// We do not bundle the TypeScript compiler (would balloon the CLI by
// >10x). Instead the operations target the high-value, well-bounded
// cases that ad-hoc regex routinely gets wrong:
//
//   - ast_add_import     : add (or dedupe) an import statement
//   - ast_remove_import  : remove an import by source path
//   - ast_rename_symbol  : rename an identifier across a file with
//                          comment / string / regex exclusion
//   - ast_replace_function_body : replace the body of a top-level
//                          function or method by name, preserving
//                          signature, decorators and surrounding code

function isJsLike(file: string): boolean {
  return /\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/i.test(file);
}

async function loadAndCheck(ctx: { config: { workspace: string; sandbox_mode: string } }, relPath: string): Promise<{ abs: string; rel: string; content: string }> {
  if (ctx.config.sandbox_mode === "read-only") throw new Error("AST patches are disabled in read-only mode.");
  const abs = await resolveToolPath(ctx.config as any, relPath, true);
  const rel = path.relative(ctx.config.workspace, abs);
  if (!isJsLike(rel)) throw new Error(`AST tools only support .ts/.tsx/.js/.jsx/.mjs/.cjs/.mts/.cts (got ${path.extname(rel)}).`);
  const rules = await loadProjectRules(ctx.config.workspace).catch(() => null);
  if (rules) {
    const violation = pathViolation(rules, rel);
    if (violation) throw new Error(`AST: refused — ${rel} matches forbidden_paths rule "${violation}".`);
  }
  const content = await readFile(abs, "utf8");
  return { abs, rel, content };
}

async function commit(abs: string, rel: string, before: string, after: string): Promise<string> {
  if (before === after) return `No change: ${rel} already matches the requested AST.`;
  await writeFile(abs, after, "utf8");
  const diff = previewDiff(before, after, { maxLines: 80 });
  return `Updated ${rel}.\n\n${diff}`;
}

// Find the next non-whitespace, non-newline, non-comment token at or
// after index i. Used to walk over keyword sequences like
// "export async function foo".
function skipTrivia(tokens: Token[], i: number): number {
  while (i < tokens.length) {
    const t = tokens[i]!;
    if (t.kind === "whitespace" || t.kind === "newline" || t.kind === "comment-line" || t.kind === "comment-block") {
      i++;
      continue;
    }
    return i;
  }
  return i;
}

interface ImportInfo {
  start: number;
  end: number;
  source: string;
  raw: string;
}

function findImports(content: string): ImportInfo[] {
  const tokens = lex(content);
  const out: ImportInfo[] = [];
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i]!;
    if (t.kind === "ident" && t.text === "import") {
      // Skip leading export-conflict (e.g. `import type X`).
      let j = i + 1;
      // Walk forward until we hit a `from` keyword followed by a string,
      // or a bare `import "side-effect"`.
      let sawFrom = false;
      let sourceToken: Token | null = null;
      while (j < tokens.length) {
        const tj = tokens[j]!;
        if (tj.kind === "newline" && j > i + 1 && tokens[j - 1]?.kind !== "punct") {
          // Imports must terminate by line end or semicolon. We tolerate
          // wrapped multi-line imports by only treating newline as
          // terminator when not inside braces.
        }
        if (tj.kind === "ident" && tj.text === "from") {
          sawFrom = true;
          j++;
          continue;
        }
        if ((tj.kind === "string" || tj.kind === "template") && (sawFrom || tokens.slice(i + 1, j).every((x) => x.kind === "whitespace" || x.kind === "newline" || x.kind === "comment-line" || x.kind === "comment-block"))) {
          sourceToken = tj;
          j++;
          break;
        }
        // Stop on hard statement boundaries that aren't part of an import.
        if (tj.kind === "punct" && tj.text === ";") break;
        j++;
      }
      if (sourceToken) {
        // Extend through trailing semicolon + newline.
        let end = j;
        while (end < tokens.length && tokens[end]!.kind === "whitespace") end++;
        if (end < tokens.length && tokens[end]!.kind === "punct" && tokens[end]!.text === ";") end++;
        if (end < tokens.length && tokens[end]!.kind === "newline") end++;
        const startOff = t.start;
        const endOff = tokens[end - 1]!.end;
        out.push({
          start: startOff,
          end: endOff,
          source: sourceToken.text.slice(1, -1),
          raw: content.slice(startOff, endOff),
        });
        i = end;
        continue;
      }
    }
    i++;
  }
  return out;
}

export const astAddImportTool: ToolModule = {
  name: "ast_add_import",
  description:
    "Add an import statement to a JS/TS file. If a matching import already exists, merges named imports instead of duplicating. Statement is inserted after the directive prologue and any leading import block.",
  schema: {
    type: "object",
    required: ["path", "source"],
    properties: {
      path: { type: "string" },
      source: { type: "string", description: 'Module specifier, e.g. "node:fs" or "./util.js".' },
      default_name: { type: "string", description: "Identifier for default import." },
      named: { type: "array", items: { type: "string" }, description: 'Named import identifiers (or aliased forms like "foo as bar").' },
      namespace: { type: "string", description: 'Namespace alias for `import * as X from "…"`.' },
      type_only: { type: "boolean" },
    },
  },
  async run(input, ctx) {
    const { abs, rel, content } = await loadAndCheck(ctx as any, String(input.path));
    const source = String(input.source);
    const defaultName = input.default_name ? String(input.default_name) : "";
    const named: string[] = Array.isArray(input.named) ? input.named.map(String) : [];
    const namespace = input.namespace ? String(input.namespace) : "";
    const typeOnly = Boolean(input.type_only);

    if (!defaultName && !named.length && !namespace) {
      // Side-effect import.
      const imports = findImports(content);
      if (imports.some((entry) => entry.source === source)) {
        return `No change: ${rel} already imports "${source}".`;
      }
      const insertAt = insertionPoint(content);
      const line = `import "${source}";\n`;
      return commit(abs, rel, content, content.slice(0, insertAt) + line + content.slice(insertAt));
    }

    // Check for an existing import to merge into.
    const imports = findImports(content);
    const existing = imports.find((entry) => entry.source === source);
    if (existing) {
      const merged = mergeImport(existing.raw, { defaultName, named, namespace, typeOnly, source });
      if (merged === existing.raw) return `No change: ${rel} already imports the requested names from "${source}".`;
      const updated = content.slice(0, existing.start) + merged + content.slice(existing.end);
      return commit(abs, rel, content, updated);
    }

    const insertAt = insertionPoint(content);
    const line = renderImport({ defaultName, named, namespace, typeOnly, source }) + "\n";
    return commit(abs, rel, content, content.slice(0, insertAt) + line + content.slice(insertAt));
  },
};

interface ImportSpec {
  defaultName: string;
  named: string[];
  namespace: string;
  typeOnly: boolean;
  source: string;
}

function renderImport(spec: ImportSpec): string {
  const parts: string[] = [];
  if (spec.defaultName) parts.push(spec.defaultName);
  if (spec.namespace) parts.push(`* as ${spec.namespace}`);
  if (spec.named.length) parts.push(`{ ${[...new Set(spec.named)].sort((a, b) => a.localeCompare(b)).join(", ")} }`);
  const head = spec.typeOnly ? "import type" : "import";
  return `${head} ${parts.join(", ")} from "${spec.source}";`;
}

function mergeImport(raw: string, spec: ImportSpec): string {
  // Extract existing named import members between { and }.
  const braceOpen = raw.indexOf("{");
  const braceClose = raw.lastIndexOf("}");
  let existingNamed: string[] = [];
  if (braceOpen !== -1 && braceClose !== -1 && braceClose > braceOpen) {
    existingNamed = raw
      .slice(braceOpen + 1, braceClose)
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
  }
  const merged = [...existingNamed];
  for (const entry of spec.named) {
    if (!merged.includes(entry)) merged.push(entry);
  }
  // For now we only merge `named`. Default + namespace addition keeps
  // existing default if present.
  const existingDefaultMatch = /import\s+(?:type\s+)?([A-Za-z_$][\w$]*)?/.exec(raw.trimStart());
  const existingDefault = existingDefaultMatch?.[1] && !/^[{*]/.test(existingDefaultMatch[1]) ? existingDefaultMatch[1] : "";
  const finalDefault = spec.defaultName || existingDefault;
  const existingNamespaceMatch = /\*\s+as\s+([A-Za-z_$][\w$]*)/.exec(raw);
  const finalNamespace = spec.namespace || existingNamespaceMatch?.[1] || "";
  const typeOnly = /^\s*import\s+type\b/.test(raw) || spec.typeOnly;
  return renderImport({ defaultName: finalDefault, namespace: finalNamespace, named: merged, typeOnly, source: spec.source });
}

function insertionPoint(content: string): number {
  // After the leading directive prologue ("use strict", "use client").
  let i = 0;
  // Skip shebang.
  if (content.startsWith("#!")) {
    const nl = content.indexOf("\n");
    if (nl !== -1) i = nl + 1;
  }
  // Skip a single leading comment block / line comments.
  while (i < content.length) {
    if (content.startsWith("//", i)) {
      const nl = content.indexOf("\n", i);
      i = nl === -1 ? content.length : nl + 1;
      continue;
    }
    if (content.startsWith("/*", i)) {
      const end = content.indexOf("*/", i + 2);
      i = end === -1 ? content.length : end + 2;
      continue;
    }
    if (content[i] === "\n" || content[i] === "\r" || content[i] === " " || content[i] === "\t") {
      i++;
      continue;
    }
    break;
  }
  // After existing import block.
  const importRegex = /^\s*import[\s\S]*?from\s+["'][^"']+["']\s*;?[\r\n]+/g;
  importRegex.lastIndex = i;
  let lastEnd = i;
  let match: RegExpExecArray | null;
  while ((match = importRegex.exec(content)) !== null) {
    if (match.index !== lastEnd) break;
    lastEnd = match.index + match[0].length;
  }
  return lastEnd;
}

export const astRemoveImportTool: ToolModule = {
  name: "ast_remove_import",
  description: "Remove all imports of a given module specifier from a JS/TS file.",
  schema: {
    type: "object",
    required: ["path", "source"],
    properties: { path: { type: "string" }, source: { type: "string" } },
  },
  async run(input, ctx) {
    const { abs, rel, content } = await loadAndCheck(ctx as any, String(input.path));
    const imports = findImports(content);
    const target = String(input.source);
    const matches = imports.filter((entry) => entry.source === target);
    if (!matches.length) return `No change: ${rel} does not import "${target}".`;
    let updated = content;
    for (const entry of [...matches].sort((a, b) => b.start - a.start)) {
      updated = updated.slice(0, entry.start) + updated.slice(entry.end);
    }
    return commit(abs, rel, content, updated);
  },
};

export const astRenameSymbolTool: ToolModule = {
  name: "ast_rename_symbol",
  description: "Rename an identifier across a file, skipping strings, regexes and comments. File-scoped — does NOT chase the rename across other files.",
  schema: {
    type: "object",
    required: ["path", "from", "to"],
    properties: {
      path: { type: "string" },
      from: { type: "string" },
      to:   { type: "string" },
    },
  },
  async run(input, ctx) {
    const { abs, rel, content } = await loadAndCheck(ctx as any, String(input.path));
    const from = String(input.from);
    const to = String(input.to);
    if (!/^[A-Za-z_$][\w$]*$/.test(from) || !/^[A-Za-z_$][\w$]*$/.test(to)) {
      throw new Error("ast_rename_symbol: from/to must be valid JS identifiers.");
    }
    const tokens = lex(content);
    const pieces: string[] = [];
    let cursor = 0;
    let renames = 0;
    for (const token of tokens) {
      if (token.kind === "ident" && token.text === from) {
        pieces.push(content.slice(cursor, token.start));
        pieces.push(to);
        cursor = token.end;
        renames++;
        continue;
      }
      // Strings / comments / regex are skipped on purpose: their text
      // stays exact in the output because we only emit pieces around
      // matched identifiers.
      void isExcludedKind;
    }
    pieces.push(content.slice(cursor));
    if (!renames) return `No change: ${rel} has no top-level identifier "${from}".`;
    return commit(abs, rel, content, pieces.join("")) + `\n(replaced ${renames} occurrence${renames === 1 ? "" : "s"})`;
  },
};

interface FunctionMatch {
  bodyStart: number;
  bodyEnd: number;
}

function findFunctionBody(content: string, name: string): FunctionMatch | null {
  const tokens = lex(content);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.kind !== "ident") continue;
    if (t.text !== name) continue;
    // Disambiguate the kind by looking back a few non-trivia tokens.
    const prev = previousSignificant(tokens, i);
    const looksDecl =
      prev?.text === "function" ||
      prev?.text === "async" ||
      prev?.text === "*" ||
      (prev?.text === "const" || prev?.text === "let" || prev?.text === "var") ||
      // method short-hand inside class/object: previous significant is
      // typically a newline-ish — accept it.
      false;
    // Find the next `(` paren and its matching close.
    let j = i + 1;
    while (j < tokens.length && tokens[j]!.kind !== "punct") j = skipTrivia(tokens, j + 1);
    if (j >= tokens.length || tokens[j]!.text !== "(") continue;
    const closeParen = findMatchingClose(tokens, j);
    if (closeParen === -1) continue;
    // Allow optional return-type annotation tokens until we hit the
    // body-opening `{`.
    let k = closeParen + 1;
    let braceIndex = -1;
    while (k < tokens.length) {
      const tk = tokens[k]!;
      if (tk.kind === "punct" && tk.text === "{") { braceIndex = k; break; }
      if (tk.kind === "newline" && braceIndex === -1) { k++; continue; }
      if (tk.kind === "punct" && (tk.text === ";" || tk.text === "}")) break;
      k++;
    }
    if (braceIndex === -1) continue;
    if (!looksDecl) {
      // For object/class methods we don't have a `function` keyword.
      // Accept the match if prev is newline/punct/whitespace.
      if (prev && prev.kind === "ident" && !["return", "function", "async"].includes(prev.text)) {
        // could be a call like `foo(args) { … }` — usually not legal as
        // a method declaration at this position, but accept anyway.
      }
    }
    const closeBrace = findMatchingClose(tokens, braceIndex);
    if (closeBrace === -1) continue;
    return { bodyStart: tokens[braceIndex]!.start, bodyEnd: tokens[closeBrace]!.end };
  }
  return null;
}

function previousSignificant(tokens: Token[], i: number): Token | null {
  for (let j = i - 1; j >= 0; j--) {
    const t = tokens[j]!;
    if (t.kind === "whitespace" || t.kind === "newline" || t.kind === "comment-line" || t.kind === "comment-block") continue;
    return t;
  }
  return null;
}

export const astReplaceFunctionBodyTool: ToolModule = {
  name: "ast_replace_function_body",
  description: "Replace the body (between `{` and `}`) of a named function or method. Preserves the signature and surrounding code.",
  schema: {
    type: "object",
    required: ["path", "name", "body"],
    properties: {
      path: { type: "string" },
      name: { type: "string", description: "Function or method identifier." },
      body: { type: "string", description: "New body INCLUDING the surrounding braces, e.g. `{\\n  return 42;\\n}`." },
    },
  },
  async run(input, ctx) {
    const { abs, rel, content } = await loadAndCheck(ctx as any, String(input.path));
    const name = String(input.name);
    const body = String(input.body);
    if (!/^\s*\{/.test(body) || !/\}\s*$/.test(body)) {
      throw new Error("ast_replace_function_body: body must include the outer { and }.");
    }
    const match = findFunctionBody(content, name);
    if (!match) throw new Error(`ast_replace_function_body: could not find function "${name}" in ${rel}.`);
    const updated = content.slice(0, match.bodyStart) + body + content.slice(match.bodyEnd);
    return commit(abs, rel, content, updated);
  },
};
