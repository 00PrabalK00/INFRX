import React, { useEffect, useState } from "react";
import { Box, Text, useInput } from "ink";
import TextInput from "ink-text-input";
import { listVisibleCommands } from "../commands/registry.js";
import { getTheme } from "../outputStyles/themes.js";

interface Props {
  disabled: boolean;
  onSubmit: (value: string) => void;
}

interface Suggestion {
  name: string;
  description: string;
}

const ALL_COMMANDS: Suggestion[] = listVisibleCommands()
  .map((command) => ({ name: `/${command.name}`, description: command.description }))
  .sort((a, b) => a.name.localeCompare(b.name));

const MAX_VISIBLE = 10;

export const Input: React.FC<Props> = ({ disabled, onSubmit }) => {
  const theme = getTheme();
  const [value, setValue] = useState("");
  const [cursor, setCursor] = useState(0);

  const head = value.split(/\s+/)[0] ?? "";
  const isSlash = value.startsWith("/") && !value.includes(" ");
  const prefix = isSlash ? head.toLowerCase() : "";
  const matches = isSlash
    ? ALL_COMMANDS.filter((command) => command.name.toLowerCase().startsWith(prefix))
    : [];
  const visible = matches.slice(0, MAX_VISIBLE);
  const overflow = matches.length - visible.length;

  useEffect(() => {
    if (cursor >= visible.length) setCursor(Math.max(0, visible.length - 1));
  }, [visible.length, cursor]);

  useEffect(() => {
    if (!isSlash) setCursor(0);
  }, [isSlash]);

  useInput((_input, key) => {
    if (disabled) return;
    if (!visible.length) return;
    if (key.upArrow) {
      setCursor((current) => (current <= 0 ? visible.length - 1 : current - 1));
    } else if (key.downArrow) {
      setCursor((current) => (current >= visible.length - 1 ? 0 : current + 1));
    } else if (key.tab) {
      const pick = visible[cursor];
      if (pick) setValue(`${pick.name} `);
    }
  });

  const accept = (raw: string) => {
    if (disabled) return;
    let final = raw.trim();
    // If a suggestion is highlighted but the user hit Enter without
    // pressing Tab first, expand to the highlighted command. Keeps the
    // arrow-key UX sensible: pick + Enter just works.
    if (visible.length && final.toLowerCase() === prefix && prefix !== "") {
      const pick = visible[cursor];
      if (pick) final = pick.name;
    }
    if (!final) return;
    setValue("");
    setCursor(0);
    onSubmit(final);
  };

  const borderColor = disabled ? theme.dim : isSlash && visible.length ? theme.accent : theme.border;
  const promptGlyph = disabled ? "…" : ">";

  return (
    <Box flexDirection="column">
      {visible.length > 0 && (
        <Box flexDirection="column" borderStyle="round" borderColor={theme.accent} paddingX={1}>
          <Text color={theme.accent} bold>
            slash commands  <Text dimColor>· ↑↓ select  tab fill  enter run</Text>
          </Text>
          {visible.map((suggestion, index) => {
            const selected = index === cursor;
            return (
              <Box key={suggestion.name}>
                <Text color={selected ? theme.accent : undefined} bold={selected}>
                  {selected ? "› " : "  "}
                  {suggestion.name.padEnd(14)}
                </Text>
                <Text dimColor>{suggestion.description}</Text>
              </Box>
            );
          })}
          {overflow > 0 && (
            <Text dimColor>  … {overflow} more — keep typing to narrow</Text>
          )}
        </Box>
      )}
      <Box flexDirection="column">
        <Box borderStyle="round" borderColor={borderColor} paddingX={1}>
          <Text color={theme.accent} bold>{promptGlyph}</Text>
          <Text> </Text>
          <TextInput
            value={value}
            onChange={setValue}
            onSubmit={accept}
            placeholder={disabled ? "working..." : "ask anything, or type / for commands · @path attaches a file"}
          />
        </Box>
        {!disabled && !visible.length && value.length === 0 && (
          <Box paddingX={2}>
            <Text dimColor>enter</Text>
            <Text dimColor>  send  ·  </Text>
            <Text dimColor>/</Text>
            <Text dimColor>  commands  ·  </Text>
            <Text dimColor>@</Text>
            <Text dimColor>  attach  ·  </Text>
            <Text dimColor>ctrl+c</Text>
            <Text dimColor>  exit</Text>
          </Box>
        )}
      </Box>
    </Box>
  );
};
