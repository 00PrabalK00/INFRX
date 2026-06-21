import React from "react";
import { Box, Text } from "ink";
import type { AgentEvent } from "../state/agent.js";
import { getTheme } from "../outputStyles/themes.js";

interface Props {
  events: AgentEvent[];
}

interface Row {
  color: string;
  label: string;
  block: boolean;
}

function rowFor(type: AgentEvent["type"], theme: ReturnType<typeof getTheme>): Row {
  switch (type) {
    case "user":
      return { color: theme.user, label: "you", block: true };
    case "assistant":
      return { color: theme.accent, label: "agent", block: true };
    case "tool":
      return { color: theme.tool, label: "tool", block: false };
    case "error":
      return { color: theme.error, label: "err", block: false };
    case "info":
    default:
      return { color: theme.info, label: "", block: false };
  }
}

export const History: React.FC<Props> = ({ events }) => {
  const theme = getTheme();
  return (
    <Box flexDirection="column" paddingX={1}>
      {events.map((event, index) => {
        const row = rowFor(event.type, theme);
        if (row.block) {
          return (
            <Box key={index} flexDirection="row" marginTop={1}>
              <Box marginRight={1}>
                <Text color={row.color} bold>▎</Text>
              </Box>
              <Box flexDirection="column" flexGrow={1}>
                <Text color={row.color} bold>{row.label}</Text>
                <Text color={event.type === "assistant" ? theme.agent : undefined}>
                  {event.text}
                </Text>
              </Box>
            </Box>
          );
        }
        if (event.type === "tool") {
          return (
            <Box key={index}>
              <Text color={row.color}>  › </Text>
              <Text color={row.color} dimColor>{event.text}</Text>
            </Box>
          );
        }
        if (event.type === "error") {
          return (
            <Box key={index}>
              <Text color={row.color} bold>  ! </Text>
              <Text color={row.color}>{event.text}</Text>
            </Box>
          );
        }
        return (
          <Box key={index}>
            <Text dimColor>  {event.text}</Text>
          </Box>
        );
      })}
    </Box>
  );
};
