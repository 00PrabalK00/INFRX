import React from "react";
import { Box, Text } from "ink";
import path from "node:path";
import type { Config, Session } from "../types/index.js";
import { getTheme } from "../outputStyles/themes.js";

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

function bar(ratio: number, width = 12): string {
  const filled = Math.max(0, Math.min(width, Math.round(ratio * width)));
  return "▰".repeat(filled) + "▱".repeat(width - filled);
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
  adsEnabled?: boolean | null;
  adAvailableUsd?: number | null;
}

function statusInfo(status: Props["status"]): { glyph: string; color: string; label: string } {
  switch (status) {
    case "thinking":
      return { glyph: "◐", color: "yellow", label: "thinking" };
    case "tool":
      return { glyph: "◑", color: "cyan", label: "tool" };
    case "error":
      return { glyph: "●", color: "red", label: "error" };
    default:
      return { glyph: "●", color: "green", label: "ready" };
  }
}

export const StatusBar: React.FC<Props> = ({ config, session, status, adsEnabled, adAvailableUsd }) => {
  const theme = getTheme();
  const total = (session.receipts ?? []).reduce((sum, item) => sum + Number(item.cost_usd ?? 0), 0);
  const info = statusInfo(status);
  const tokens = estimateTokens(session);
  const ratio = Math.min(1, tokens / CONTEXT_BUDGET_TOKENS);
  const ctxColor = ratio > 0.85 ? "red" : ratio > 0.6 ? "yellow" : theme.accent;
  return (
    <Box flexDirection="column" paddingX={1} marginBottom={1}>
      <Box>
        <Text color={info.color}>{info.glyph}</Text>
        <Text> </Text>
        <Text bold color={theme.accent}>InfrenceX</Text>
        <Text dimColor>  ·  </Text>
        <Text>{config.model}</Text>
        <Text dimColor>  ·  </Text>
        <Text color={ctxColor}>{bar(ratio)}</Text>
        <Text dimColor> {Math.round(ratio * 100)}% </Text>
        <Text dimColor>({formatTokens(tokens)}/{formatTokens(CONTEXT_BUDGET_TOKENS)})</Text>
        <Text dimColor>  ·  </Text>
        <Text>${total.toFixed(4)}</Text>
      </Box>
      <Box>
        <Text dimColor>
          {path.basename(config.workspace)} · {config.sandbox_mode} · {config.approval_policy} · {config.project_trusted ? "trusted" : "untrusted"} · {info.label}
          {adsEnabled === true ? ` · ads on${typeof adAvailableUsd === "number" ? ` ($${adAvailableUsd.toFixed(3)})` : ""}` : ""}
          {adsEnabled === false ? " · ads off" : ""}
        </Text>
      </Box>
    </Box>
  );
};
