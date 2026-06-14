import React, { useState } from "react";
import { Box, Text, useInput } from "ink";
import { getTheme } from "../../outputStyles/themes.js";

export interface SelectOption {
  label: string;
  value: string;
  description?: string;
}

interface Props {
  title: string;
  options: SelectOption[];
  onSelect: (value: string) => void;
  onCancel: () => void;
}

export const SelectDialog: React.FC<Props> = ({ title, options, onSelect, onCancel }) => {
  const theme = getTheme();
  const [index, setIndex] = useState(0);
  useInput((input, key) => {
    if (key.escape) onCancel();
    if (key.upArrow) setIndex((prev) => Math.max(0, prev - 1));
    if (key.downArrow) setIndex((prev) => Math.min(options.length - 1, prev + 1));
    if (key.return) onSelect(options[index]!.value);
    const numeric = Number(input);
    if (Number.isInteger(numeric) && numeric >= 1 && numeric <= options.length) {
      onSelect(options[numeric - 1]!.value);
    }
  });
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={theme.accent} paddingX={1} marginY={1}>
      <Text color={theme.accent} bold>{title}</Text>
      {options.map((option, i) => (
        <Box key={option.value}>
          <Text color={i === index ? theme.accent : undefined}>{i === index ? "› " : "  "}{i + 1}. {option.label}</Text>
          {option.description ? <Text dimColor>  ·  {option.description}</Text> : null}
        </Box>
      ))}
      <Box marginTop={1}>
        <Text dimColor>[↑/↓] move  [enter] select  [1-{options.length}] jump  [esc] cancel</Text>
      </Box>
    </Box>
  );
};
