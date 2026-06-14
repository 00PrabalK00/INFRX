import React, { useEffect, useState } from "react";
import { Box, Text } from "ink";
import TextInput from "ink-text-input";
import { listVisibleCommands } from "../commands/registry.js";

interface Props {
  disabled: boolean;
  onSubmit: (value: string) => void;
}

const SLASH_COMMANDS = listVisibleCommands().map((command) => `/${command.name}`);

export const Input: React.FC<Props> = ({ disabled, onSubmit }) => {
  const [value, setValue] = useState("");
  const [suggestions, setSuggestions] = useState<string[]>([]);

  useEffect(() => {
    if (value.startsWith("/")) {
      const prefix = value.split(/\s+/)[0]!.toLowerCase();
      setSuggestions(SLASH_COMMANDS.filter((command) => command.startsWith(prefix) && command !== prefix).slice(0, 5));
    } else {
      setSuggestions([]);
    }
  }, [value]);

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="gray" paddingX={1}>
      <Box>
        <Text color="cyan">{disabled ? "…" : ">"}</Text>
        <Text> </Text>
        <TextInput
          value={value}
          onChange={setValue}
          onSubmit={(submitted) => {
            if (disabled) return;
            const trimmed = submitted.trim();
            if (!trimmed) return;
            setValue("");
            setSuggestions([]);
            onSubmit(trimmed);
          }}
          placeholder={disabled ? "working..." : "ask anything, or type /help"}
        />
      </Box>
      {suggestions.length > 0 && (
        <Box flexDirection="column" marginTop={1}>
          {suggestions.map((suggestion) => (
            <Text key={suggestion} dimColor>
              {suggestion}
            </Text>
          ))}
        </Box>
      )}
    </Box>
  );
};
