import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Config } from "../types/index.js";
import { api } from "./api.js";
import { extractSymbols, scanRepo, type RepoFile } from "./codeIndex.js";

// Semantic retrieval over the workspace.
//
// Wire model:
//   - Chunks of source code are sent to the gateway's /api/embed.
//   - The gateway returns float vectors. We cache locally in memory.
//   - For a query we embed the query and cosine-rank chunks.
//
// Local fallback (offline / gateway error):
//   - We synthesize a *coarse* token-bag pseudo-embedding from
//     stop-word-filtered tokens. Useless for "explain this concept"
//     but still helpful for "where do we mention X" — and it lets
//     the rest of the agent loop work without the gateway endpoint.
//
// The gateway endpoint is documented as POST /api/embed
//   { texts: string[], model?: string } -> { vectors: number[][] }
// The CLI handles 404 (no endpoint) by switching to the fallback
// silently the first time and remembering for the session.

export interface CodeChunk {
  file: string;
  start_line: number;
  end_line: number;
  text: string;
  symbols: string[];
}

const CHUNK_LINES = 80;
const CHUNK_OVERLAP = 12;
const MAX_CHUNKS_PER_FILE = 24;

export async function chunkRepo(root: string): Promise<CodeChunk[]> {
  const files = await scanRepo(root, 4_000);
  const chunks: CodeChunk[] = [];
  for (const file of files) {
    const chunked = await chunkFile(root, file);
    chunks.push(...chunked);
  }
  return chunks;
}

async function chunkFile(root: string, file: RepoFile): Promise<CodeChunk[]> {
  let content: string;
  try {
    content = await readFile(path.join(root, file.path), "utf8");
  } catch {
    return [];
  }
  if (content.length > 1_500_000) return [];
  const lines = content.split(/\r?\n/);
  if (!lines.length) return [];
  const symbols = extractSymbols(file.path, content);
  const out: CodeChunk[] = [];
  for (let start = 0; start < lines.length && out.length < MAX_CHUNKS_PER_FILE; start += CHUNK_LINES - CHUNK_OVERLAP) {
    const end = Math.min(lines.length, start + CHUNK_LINES);
    const slice = lines.slice(start, end).join("\n");
    if (!slice.trim()) continue;
    const inRange = symbols.filter((symbol) => symbol.line >= start + 1 && symbol.line <= end).map((symbol) => symbol.name);
    out.push({
      file: file.path,
      start_line: start + 1,
      end_line: end,
      text: slice,
      symbols: inRange,
    });
    if (end === lines.length) break;
  }
  return out;
}

const STOP_WORDS = new Set([
  "the","a","an","of","to","in","is","it","and","or","for","on","at","with","as","be","by","this","that","from","return","const","let","var","function","class","import","export","new","if","else","null","true","false","undefined","void","async","await","try","catch","throw","string","number","boolean","interface","type","public","private","protected","static",
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((token) => token.length >= 2 && !STOP_WORDS.has(token));
}

const HASH_DIMENSIONS = 256;

function pseudoEmbed(text: string): number[] {
  const tokens = tokenize(text);
  const vec = new Array<number>(HASH_DIMENSIONS).fill(0);
  for (const token of tokens) {
    let h = 5381;
    for (let i = 0; i < token.length; i++) h = (h * 33) ^ token.charCodeAt(i);
    const idx = Math.abs(h) % HASH_DIMENSIONS;
    vec[idx]! += 1;
  }
  const norm = Math.sqrt(vec.reduce((sum, v) => sum + v * v, 0)) || 1;
  return vec.map((v) => v / norm);
}

function cosine(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    dot += av * bv;
    na += av * av;
    nb += bv * bv;
  }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

let gatewayEmbedDisabled = false;

async function embedRemote(config: Config, texts: string[]): Promise<number[][] | null> {
  if (gatewayEmbedDisabled) return null;
  try {
    const res = await api(config, "/api/embed", {
      method: "POST",
      body: JSON.stringify({ texts }),
    });
    const vectors = res.data?.vectors;
    if (!Array.isArray(vectors)) return null;
    return vectors as number[][];
  } catch (error: any) {
    if (/404|405/.test(String(error?.message ?? ""))) {
      gatewayEmbedDisabled = true;
    }
    return null;
  }
}

export async function embed(config: Config, texts: string[]): Promise<{ vectors: number[][]; provider: "gateway" | "local" }> {
  const remote = await embedRemote(config, texts);
  if (remote && remote.length === texts.length) {
    return { vectors: remote, provider: "gateway" };
  }
  return { vectors: texts.map(pseudoEmbed), provider: "local" };
}

export interface SemanticHit {
  chunk: CodeChunk;
  score: number;
}

interface ChunkCache {
  root: string;
  builtAt: number;
  chunks: CodeChunk[];
  vectors: number[][];
  provider: "gateway" | "local";
}

let cache: ChunkCache | null = null;
const CACHE_TTL_MS = 5 * 60 * 1000;

export async function semanticSearch(config: Config, query: string, limit = 10, force = false): Promise<{ provider: "gateway" | "local"; hits: SemanticHit[] }> {
  const now = Date.now();
  if (force || !cache || cache.root !== config.workspace || now - cache.builtAt > CACHE_TTL_MS) {
    const chunks = await chunkRepo(config.workspace);
    const embedded = await embed(config, chunks.map((entry) => `${entry.file}\n${entry.text}`));
    cache = {
      root: config.workspace,
      builtAt: now,
      chunks,
      vectors: embedded.vectors,
      provider: embedded.provider,
    };
  }
  const queryEmbed = await embed(config, [query]);
  const qv = queryEmbed.vectors[0]!;
  const hits: SemanticHit[] = cache.chunks
    .map((chunk, index) => ({ chunk, score: cosine(qv, cache!.vectors[index]!) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, Math.min(40, limit)));
  return { provider: cache.provider, hits };
}
