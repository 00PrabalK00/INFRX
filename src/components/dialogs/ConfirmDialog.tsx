import React, { useEffect } from "react";
import { Box, Text, useInput } from "ink";
import { getTheme } from "../../outputStyles/themes.js";

interface Props {
  message: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmDialog: React.FC<Props> = ({ message, onConfirm, onCancel }) => {
  const theme = getTheme();
  useInput((input, key) => {
    if (key.escape) onCancel();
    if (input?.toLowerCase() === "y" || key.return) onConfirm();
    if (input?.toLowerCase() === "n") onCancel();
  });
  useEffect(() => () => undefined, []);
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={theme.accent} paddingX={1} marginY={1}>
      <Text color={theme.accent} bold>Confirm</Text>
      <Text>{message}</Text>
      <Box marginTop={1}>
        <Text dimColor>[y] yes  </Text>
        <Text dimColor>[n] no  </Text>
        <Text dimColor>[esc] cancel</Text>
      </Box>
    </Box>
  );
};
