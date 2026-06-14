import React from "react";
import { Box, Text } from "ink";
import type { AgentEvent } from "../state/agent.js";

interface Props {
  events: AgentEvent[];
}

function roleColor(type: AgentEvent["type"]): string {
  switch (type) {
    case "user":
      return "cyan";
    case "assistant":
      return "white";
    case "tool":
      return "magenta";
    case "info":
      return "gray";
    case "error":
      return "red";
    default:
      return "gray";
  }
}

function rolePrefix(type: AgentEvent["type"]): string {
  switch (type) {
    case "user":
      return "you";
    case "assistant":
      return "agent";
    case "tool":
      return "tool";
    case "info":
      return "    ";
    case "error":
      return "err ";
    default:
      return "    ";
  }
}

export const History: React.FC<Props> = ({ events }) => (
  <Box flexDirection="column" paddingX={1}>
    {events.map((event, index) => (
      <Box key={index} flexDirection="column" marginBottom={event.type === "assistant" || event.type === "user" ? 1 : 0}>
        <Box>
          <Text color={roleColor(event.type)} bold>
            {rolePrefix(event.type)}
          </Text>
          <Text>  </Text>
          <Text color={roleColor(event.type)}>{event.text}</Text>
        </Box>
      </Box>
    ))}
  </Box>
);
