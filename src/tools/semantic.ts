import type { ToolModule } from "../types/index.js";
import { semanticSearch } from "../services/embeddings.js";

export const semanticSearchTool: ToolModule = {
  name: "semantic_search",
  description:
    "Rank codebase chunks against a natural-language query. Uses gateway embeddings when available, falls back to a local token-bag pseudo-embedding offline (less precise but still useful). Returns file:start-end + score + first lines per hit.",
  schema: {
    type: "object",
    required: ["query"],
    properties: {
      query: { type: "string" },
      limit: { type: "integer" },
      refresh: { type: "boolean", description: "Force re-chunk + re-embed (cache TTL is 5 minutes)." },
    },
  },
  async run(input, ctx) {
    const result = await semanticSearch(ctx.config, String(input.query), Number(input.limit ?? 8), Boolean(input.refresh));
    if (!result.hits.length) return "No matches.";
    const head = `provider=${result.provider}  ·  ${result.hits.length} hit${result.hits.length === 1 ? "" : "s"}`;
    const body = result.hits.map((entry) => {
      const preview = entry.chunk.text.split(/\r?\n/).slice(0, 3).join(" ⏎ ").slice(0, 160);
      const sym = entry.chunk.symbols.length ? `  symbols=${entry.chunk.symbols.slice(0, 5).join(",")}` : "";
      return `${entry.chunk.file}:${entry.chunk.start_line}-${entry.chunk.end_line}  score=${entry.score.toFixed(3)}${sym}\n  ${preview}`;
    }).join("\n\n");
    return `${head}\n\n${body}`;
  },
};
