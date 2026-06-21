// Minimal JS/TS lexer.
//
// Not a parser. Produces a flat token stream sufficient for the AST-
// aware patch tool to:
//
//   - skip strings, regexes, comments (so we never rename inside text)
//   - find balanced braces (so we can find a function body)
//   - locate top-level identifier references (with word boundaries)
//
// Why not bundle the TypeScript compiler: it would balloon the CLI
// from ~700 KB to >10 MB. This lexer fits in a screen and covers the
// 80% case (top-level renames, import insertion, function-body swap).
//
// Limitations we accept on purpose:
//
//   - JSX is treated as regular tokens. Self-closing `<Foo/>` doesn't
//     confuse the lexer because `<` is a punctuator and identifiers are
//     produced normally; comments and strings inside JSX text are not
//     classified specially but we don't claim full JSX semantics.
//   - Template literals' embedded `${ }` expressions are scanned as a
//     single string token. That's fine because we never rename inside a
//     template literal — false negatives, never false positives.
//   - Regex/division ambiguity uses a small look-back heuristic.

export type TokenKind =
  | "ident"
  | "string"
  | "template"
  | "regex"
  | "comment-line"
  | "comment-block"
  | "punct"
  | "number"
  | "newline"
  | "whitespace";

export interface Token {
  kind: TokenKind;
  start: number;
  end: number;
  text: string;
}

const IDENT_START = /[A-Za-z_$]/;
const IDENT_PART = /[A-Za-z0-9_$]/;
const DIGIT = /[0-9]/;

const REGEX_PRECEDED_BY = new Set<string>([
  "(", "[", "{", "=", ",", ";", ":", "?",
  "&", "|", "!", "+", "-", "*", "/", "%",
  "<", ">", "^", "~",
  "return", "typeof", "throw", "delete", "instanceof", "in", "void", "new", "do", "else", "case", "yield", "await",
]);

function isRegexContext(prev: Token | null): boolean {
  if (!prev) return true;
  if (prev.kind === "punct" || prev.kind === "newline" || prev.kind === "whitespace") {
    return REGEX_PRECEDED_BY.has(prev.text);
  }
  if (prev.kind === "ident") return REGEX_PRECEDED_BY.has(prev.text);
  return false;
}

export function lex(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = source.length;
  let lastSignificant: Token | null = null;

  while (i < n) {
    const start = i;
    const ch = source[i]!;

    // Whitespace and newlines.
    if (ch === "\n" || ch === "\r") {
      let end = i + 1;
      if (ch === "\r" && source[end] === "\n") end++;
      tokens.push({ kind: "newline", start, end, text: source.slice(start, end) });
      i = end;
      continue;
    }
    if (ch === " " || ch === "\t") {
      let end = i + 1;
      while (end < n && (source[end] === " " || source[end] === "\t")) end++;
      tokens.push({ kind: "whitespace", start, end, text: source.slice(start, end) });
      i = end;
      continue;
    }

    // Comments.
    if (ch === "/" && source[i + 1] === "/") {
      let end = i + 2;
      while (end < n && source[end] !== "\n" && source[end] !== "\r") end++;
      const token: Token = { kind: "comment-line", start, end, text: source.slice(start, end) };
      tokens.push(token);
      i = end;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      let end = i + 2;
      while (end < n - 1 && !(source[end] === "*" && source[end + 1] === "/")) end++;
      end = Math.min(n, end + 2);
      const token: Token = { kind: "comment-block", start, end, text: source.slice(start, end) };
      tokens.push(token);
      i = end;
      continue;
    }

    // Regex literal (heuristic).
    if (ch === "/" && isRegexContext(lastSignificant)) {
      let end = i + 1;
      let inClass = false;
      while (end < n) {
        const c = source[end]!;
        if (c === "\\") { end += 2; continue; }
        if (c === "[") inClass = true;
        else if (c === "]") inClass = false;
        else if (c === "/" && !inClass) { end++; break; }
        else if (c === "\n") break;
        end++;
      }
      // Trailing flags.
      while (end < n && /[a-z]/.test(source[end]!)) end++;
      const token: Token = { kind: "regex", start, end, text: source.slice(start, end) };
      tokens.push(token);
      lastSignificant = token;
      i = end;
      continue;
    }

    // Strings.
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let end = i + 1;
      while (end < n) {
        const c = source[end]!;
        if (c === "\\") { end += 2; continue; }
        if (c === quote) { end++; break; }
        if (c === "\n") break;
        end++;
      }
      const token: Token = { kind: "string", start, end, text: source.slice(start, end) };
      tokens.push(token);
      lastSignificant = token;
      i = end;
      continue;
    }
    if (ch === "`") {
      let end = i + 1;
      let depth = 0;
      while (end < n) {
        const c = source[end]!;
        if (c === "\\") { end += 2; continue; }
        if (c === "`" && depth === 0) { end++; break; }
        if (c === "$" && source[end + 1] === "{") { depth++; end += 2; continue; }
        if (c === "}" && depth > 0) { depth--; end++; continue; }
        end++;
      }
      const token: Token = { kind: "template", start, end, text: source.slice(start, end) };
      tokens.push(token);
      lastSignificant = token;
      i = end;
      continue;
    }

    // Identifier / keyword.
    if (IDENT_START.test(ch)) {
      let end = i + 1;
      while (end < n && IDENT_PART.test(source[end]!)) end++;
      const token: Token = { kind: "ident", start, end, text: source.slice(start, end) };
      tokens.push(token);
      lastSignificant = token;
      i = end;
      continue;
    }

    // Number.
    if (DIGIT.test(ch) || (ch === "." && DIGIT.test(source[i + 1] ?? ""))) {
      let end = i + 1;
      while (end < n && /[0-9.xXeE+_\-A-Fa-f]/.test(source[end]!)) end++;
      const token: Token = { kind: "number", start, end, text: source.slice(start, end) };
      tokens.push(token);
      lastSignificant = token;
      i = end;
      continue;
    }

    // Multi-char punctuator (===, !==, =>, ?., ??, **, etc).
    const punct3 = source.slice(i, i + 3);
    const punct2 = source.slice(i, i + 2);
    if (["===", "!==", "...", "**=", "<<=", ">>="].includes(punct3)) {
      const token: Token = { kind: "punct", start, end: i + 3, text: punct3 };
      tokens.push(token);
      lastSignificant = token;
      i += 3;
      continue;
    }
    if (["==", "!=", "=>", "?.", "??", "**", "&&", "||", "<=", ">=", "<<", ">>", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "++", "--"].includes(punct2)) {
      const token: Token = { kind: "punct", start, end: i + 2, text: punct2 };
      tokens.push(token);
      lastSignificant = token;
      i += 2;
      continue;
    }

    // Single-char punctuator.
    const token: Token = { kind: "punct", start: i, end: i + 1, text: ch };
    tokens.push(token);
    lastSignificant = token;
    i++;
  }

  return tokens;
}

export function isExcludedKind(kind: TokenKind): boolean {
  return kind === "string" || kind === "template" || kind === "regex" || kind === "comment-line" || kind === "comment-block";
}

// Find the matching closer for the brace/paren at `openIndex` in tokens.
// Returns the token index of the closer, or -1 if unbalanced.
export function findMatchingClose(tokens: Token[], openIndex: number): number {
  const open = tokens[openIndex];
  if (!open) return -1;
  const pairs: Record<string, string> = { "{": "}", "(": ")", "[": "]" };
  const close = pairs[open.text];
  if (!close) return -1;
  let depth = 1;
  for (let i = openIndex + 1; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.kind !== "punct") continue;
    if (token.text === open.text) depth++;
    else if (token.text === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}
