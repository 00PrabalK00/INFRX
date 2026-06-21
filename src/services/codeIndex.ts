import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";

// Codebase index — lightweight, on-demand. No persistent embedding store
// yet (that lives in the gateway and is the next piece). For now we expose:
//
//   - scanRepo()        : file inventory with size / ext / mtime
//   - extractSymbols()  : top-level definitions via per-language regex
//   - dependencyGraph() : import → file map and reverse map
//   - recentEdits()     : recent git activity per file
//
// These power the repo_symbols / repo_recent_edits / repo_dependencies
// tools and feed the context engine when the agent has to reason about
// large codebases without dumping every file into the prompt.

const IGNORE_DIRS = new Set([
  "node_modules", ".git", "dist", "dist-server", "build", ".next",
  ".turbo", "coverage", ".cache", "target", "vendor", ".venv", "venv",
  "__pycache__", ".pytest_cache", ".mypy_cache",
]);

const CODE_EXTS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
  ".py", ".go", ".rs", ".java", ".rb", ".php",
  ".swift", ".kt", ".scala", ".cs", ".c", ".cc", ".cpp", ".h", ".hpp",
  ".sh", ".bash", ".zsh", ".fish",
  ".sql", ".graphql", ".gql",
  ".vue", ".svelte",
]);

export interface RepoFile {
  path: string;          // workspace-relative
  ext: string;
  size: number;
  mtimeMs: number;
}

export async function scanRepo(root: string, maxFiles = 20_000): Promise<RepoFile[]> {
  const out: RepoFile[] = [];
  const stack: string[] = [root];
  while (stack.length && out.length < maxFiles) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") && entry.name !== ".infrencex") {
        if (entry.isDirectory() && IGNORE_DIRS.has(entry.name)) continue;
      }
      if (IGNORE_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!CODE_EXTS.has(ext)) continue;
      try {
        const info = await stat(full);
        if (info.size > 2_000_000) continue;
        out.push({
          path: path.relative(root, full),
          ext,
          size: info.size,
          mtimeMs: info.mtimeMs,
        });
      } catch {
        // skip
      }
    }
  }
  return out;
}

export interface Symbol {
  name: string;
  kind: "function" | "class" | "interface" | "type" | "const" | "enum" | "struct" | "trait" | "method";
  file: string;
  line: number;
}

// Per-language regexes — cheap top-level capture, not a real parser. Good
// enough for "find me where User is defined" / "list all exported funcs".
const SYMBOL_PATTERNS: Array<{ exts: Set<string>; rules: Array<{ kind: Symbol["kind"]; re: RegExp }> }> = [
  {
    exts: new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]),
    rules: [
      { kind: "function", re: /^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/ },
      { kind: "class",    re: /^\s*(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/ },
      { kind: "interface",re: /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/ },
      { kind: "type",     re: /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*=/ },
      { kind: "enum",     re: /^\s*(?:export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/ },
      { kind: "const",    re: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*[:=]/ },
    ],
  },
  {
    exts: new Set([".py"]),
    rules: [
      { kind: "function", re: /^\s*(?:async\s+)?def\s+([A-Za-z_][\w]*)/ },
      { kind: "class",    re: /^\s*class\s+([A-Za-z_][\w]*)/ },
    ],
  },
  {
    exts: new Set([".go"]),
    rules: [
      { kind: "function", re: /^\s*func\s+(?:\([^)]+\)\s+)?([A-Za-z_][\w]*)/ },
      { kind: "type",     re: /^\s*type\s+([A-Za-z_][\w]*)\s+(?:struct|interface|=)/ },
    ],
  },
  {
    exts: new Set([".rs"]),
    rules: [
      { kind: "function", re: /^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_][\w]*)/ },
      { kind: "struct",   re: /^\s*(?:pub\s+)?struct\s+([A-Za-z_][\w]*)/ },
      { kind: "trait",    re: /^\s*(?:pub\s+)?trait\s+([A-Za-z_][\w]*)/ },
      { kind: "enum",     re: /^\s*(?:pub\s+)?enum\s+([A-Za-z_][\w]*)/ },
    ],
  },
];

export function extractSymbols(file: string, content: string): Symbol[] {
  const ext = path.extname(file).toLowerCase();
  const group = SYMBOL_PATTERNS.find((entry) => entry.exts.has(ext));
  if (!group) return [];
  const lines = content.split(/\r?\n/);
  const out: Symbol[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.length > 400) continue;
    for (const rule of group.rules) {
      const match = rule.re.exec(line);
      if (match && match[1]) {
        out.push({ name: match[1], kind: rule.kind, file, line: i + 1 });
        break;
      }
    }
  }
  return out;
}

export async function indexSymbols(root: string, files: RepoFile[]): Promise<Symbol[]> {
  const symbols: Symbol[] = [];
  for (const file of files) {
    try {
      const content = await readFile(path.join(root, file.path), "utf8");
      symbols.push(...extractSymbols(file.path, content));
    } catch {
      // skip unreadable
    }
  }
  return symbols;
}

// Dependency graph — naive but useful. Captures ES module / CommonJS /
// Python / Go import targets and resolves relative paths to workspace
// files. External package imports stay as opaque names.
const IMPORT_PATTERNS: Array<{ exts: Set<string>; res: RegExp[] }> = [
  {
    exts: new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]),
    res: [
      /(?:^|\s)import\s+(?:[^'"]*\s+from\s+)?["']([^"']+)["']/g,
      /(?:^|\s)require\(\s*["']([^"']+)["']\s*\)/g,
      /(?:^|\s)import\(\s*["']([^"']+)["']\s*\)/g,
    ],
  },
  {
    exts: new Set([".py"]),
    res: [
      /^\s*from\s+([\w.]+)\s+import\s+/gm,
      /^\s*import\s+([\w.]+)/gm,
    ],
  },
  {
    exts: new Set([".go"]),
    res: [
      /^\s*import\s+"([^"]+)"/gm,
      /^\s*"([^"]+)"\s*$/gm, // inside import block
    ],
  },
];

export interface DependencyGraph {
  // file → list of import specifiers as they appeared in source
  imports: Map<string, string[]>;
  // resolved file → list of files that import it
  importedBy: Map<string, string[]>;
}

function resolveRelative(from: string, spec: string, files: Set<string>): string | null {
  if (!spec.startsWith(".")) return null;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
  const candidates = [
    base,
    `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.jsx`, `${base}.mjs`,
    `${base}/index.ts`, `${base}/index.tsx`, `${base}/index.js`, `${base}/index.mjs`,
  ];
  for (const candidate of candidates) {
    if (files.has(candidate)) return candidate;
    // CLI .js -> .ts swap (TypeScript ESM convention).
    if (candidate.endsWith(".js")) {
      const tsCandidate = candidate.replace(/\.js$/, ".ts");
      if (files.has(tsCandidate)) return tsCandidate;
      const tsxCandidate = candidate.replace(/\.js$/, ".tsx");
      if (files.has(tsxCandidate)) return tsxCandidate;
    }
  }
  return null;
}

export async function dependencyGraph(root: string, files: RepoFile[]): Promise<DependencyGraph> {
  const imports = new Map<string, string[]>();
  const importedBy = new Map<string, string[]>();
  const fileSet = new Set(files.map((entry) => entry.path.split(path.sep).join("/")));
  for (const file of files) {
    const ext = file.ext;
    const group = IMPORT_PATTERNS.find((entry) => entry.exts.has(ext));
    if (!group) continue;
    let content: string;
    try {
      content = await readFile(path.join(root, file.path), "utf8");
    } catch {
      continue;
    }
    const fromPosix = file.path.split(path.sep).join("/");
    const found: string[] = [];
    for (const re of group.res) {
      re.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = re.exec(content)) !== null) {
        const spec = match[1]!;
        found.push(spec);
        const resolved = resolveRelative(fromPosix, spec, fileSet);
        if (resolved) {
          if (!importedBy.has(resolved)) importedBy.set(resolved, []);
          importedBy.get(resolved)!.push(fromPosix);
        }
      }
    }
    if (found.length) imports.set(fromPosix, found);
  }
  return { imports, importedBy };
}

export interface RecentEdit {
  path: string;
  commit: string;
  subject: string;
  ageSeconds: number;
}

export async function recentEdits(root: string, limit = 20): Promise<RecentEdit[]> {
  return new Promise((resolve) => {
    const child = spawn(
      "git",
      ["log", `-n`, String(Math.max(5, limit * 4)), "--name-only", "--pretty=format:%H%x09%ct%x09%s"],
      { cwd: root, stdio: ["ignore", "pipe", "ignore"] },
    );
    let stdout = "";
    child.stdout.on("data", (chunk) => (stdout += chunk.toString()));
    child.on("error", () => resolve([]));
    child.on("close", () => {
      const out: RecentEdit[] = [];
      const seen = new Set<string>();
      const now = Math.floor(Date.now() / 1000);
      let commit = "";
      let ts = 0;
      let subject = "";
      for (const raw of stdout.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        if (line.includes("\t")) {
          const parts = line.split("\t");
          if (parts.length >= 3 && /^[0-9a-f]{7,}$/i.test(parts[0]!)) {
            commit = parts[0]!;
            ts = Number(parts[1]) || 0;
            subject = parts.slice(2).join("\t");
            continue;
          }
        }
        if (!commit || seen.has(line)) continue;
        seen.add(line);
        out.push({ path: line, commit, subject, ageSeconds: now - ts });
        if (out.length >= limit) break;
      }
      resolve(out);
    });
  });
}

let cache: { root: string; files: RepoFile[]; symbols: Symbol[]; graph: DependencyGraph; builtAt: number } | null = null;
const CACHE_TTL_MS = 30_000;

export async function getIndex(root: string, force = false): Promise<{ files: RepoFile[]; symbols: Symbol[]; graph: DependencyGraph }> {
  const now = Date.now();
  if (!force && cache && cache.root === root && now - cache.builtAt < CACHE_TTL_MS) {
    return cache;
  }
  const files = await scanRepo(root);
  const [symbols, graph] = await Promise.all([
    indexSymbols(root, files),
    dependencyGraph(root, files),
  ]);
  cache = { root, files, symbols, graph, builtAt: now };
  return cache;
}
