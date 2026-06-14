import React from "react";
import { Box, Text } from "ink";
import path from "node:path";
import type { Config, Session } from "../types/index.js";
import { getTheme } from "../outputStyles/themes.js";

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
    </Box>
  );
};
