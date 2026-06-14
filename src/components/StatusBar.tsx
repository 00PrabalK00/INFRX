import React from "react";
import { Box, Text } from "ink";
import path from "node:path";
import type { Config, Session } from "../types/index.js";
import { getTheme } from "../outputStyles/themes.js";

// Most current cloud models advertise 128k input context. Adjust via env if you
// know your provider exposes a larger window.
const CONTEXT_BUDGET_TOKENS = Number(process.env.INFRENCEX_CONTEXT_BUDGET ?? 128_000);

function estimateTokens(session: Session): number {
  let chars = 0;
  for (const message of session.messages) {
    const content = typeof message.content === "string" ? message.content : JSON.stringify(message.content);
    chars += content.length;
    if (message.tool_calls) chars += JSON.stringify(message.tool_calls).length;
  }
  return Math.ceil(chars / 4);
}

function bar(ratio: number, width = 18): string {
  const filled = Math.max(0, Math.min(width, Math.round(ratio * width)));
  return "█".repeat(filled) + "░".repeat(width - filled);
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

interface Props {
  config: Config;
  session: Session;
  status: "idle" | "thinking" | "tool" | "error";
}

function statusGlyph(status: Props["status"]): { glyph: string; color: string } {
  switch (status) {
    case "thinking":
      return { glyph: "●", color: "yellow" };
    case "tool":
      return { glyph: "●", color: "cyan" };
    case "error":
      return { glyph: "●", color: "red" };
    default:
      return { glyph: "●", color: "green" };
  }
}

export const StatusBar: React.FC<Props> = ({ config, session, status }) => {
  const theme = getTheme();
  const total = (session.receipts ?? []).reduce((sum, item) => sum + Number(item.cost_usd ?? 0), 0);
  const { glyph, color } = statusGlyph(status);
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={theme.border} paddingX={1}>
      <Box justifyContent="space-between">
        <Box>
          <Text color={color}>{glyph}</Text>
          <Text> </Text>
          <Text bold color={theme.accent}>InfrenceX</Text>
          <Text dimColor>  ·  </Text>
          <Text>{config.model}</Text>
        </Box>
        <Box>
          <Text dimColor>cost </Text>
          <Text>${total.toFixed(4)}</Text>
          <Text dimColor>  ·  sandbox </Text>
          <Text>{config.sandbox_mode}</Text>
          <Text dimColor>  ·  </Text>
          <Text>{config.failover === false ? "no-failover" : "failover on"}</Text>
        </Box>
      </Box>
      <Box>
        <Text dimColor>{path.basename(config.workspace)} · {config.project_trusted ? "trusted" : "untrusted"} · session {session.id.slice(0, 8)}</Text>
      </Box>
      {(() => {
        const tokens = estimateTokens(session);
        const ratio = Math.min(1, tokens / CONTEXT_BUDGET_TOKENS);
        const barColor = ratio > 0.85 ? "red" : ratio > 0.6 ? "yellow" : theme.accent;
        return (
          <Box>
            <Text dimColor>ctx </Text>
            <Text color={barColor}>{bar(ratio)}</Text>
            <Text dimColor>  </Text>
            <Text>{formatTokens(tokens)}</Text>
            <Text dimColor>/{formatTokens(CONTEXT_BUDGET_TOKENS)}  </Text>
            <Text dimColor>({Math.round(ratio * 100)}%)  · /compact to summarize</Text>
          </Box>
        );
      })()}
    </Box>
  );
};
