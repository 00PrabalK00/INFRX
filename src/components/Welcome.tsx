import React from "react";
import { Box, Text } from "ink";
import type { Config } from "../types/index.js";
import { getTheme } from "../outputStyles/themes.js";
import { toolNames } from "../tools/registry.js";
import type { AdPreferences } from "../services/adClient.js";

interface Props {
  config: Config;
  adPrefs?: AdPreferences | null;
  adAvailableUsd?: number | null;
}

const TIPS: Array<{ key: string; hint: string }> = [
  { key: "/", hint: "browse commands  (↑↓ select · tab fill)" },
  { key: "@path", hint: "attach a file to your prompt" },
  { key: "/model", hint: "switch model" },
  { key: "/permissions", hint: "change sandbox / approval" },
  { key: "/resume", hint: "reload a past session" },
  { key: "/ads", hint: "enable | disable | status sponsored credit" },
  { key: "Ctrl+C", hint: "exit" },
];

export const Welcome: React.FC<Props> = ({ config, adPrefs, adAvailableUsd }) => {
  const theme = getTheme();
  const tools = toolNames().length;
  const adsKnown = adPrefs !== undefined && adPrefs !== null;
  const adsOn = adsKnown && adPrefs!.enabled;
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={theme.accent} paddingX={2} paddingY={0} marginX={1} marginBottom={1}>
      <Box>
        <Text bold color={theme.accent}>InfrenceX</Text>
        <Text dimColor>  ·  cloud inference, your terminal</Text>
      </Box>
      <Box marginTop={1}>
        <Text dimColor>model </Text>
        <Text>{config.model}</Text>
        <Text dimColor>  ·  gateway </Text>
        <Text>{config.gateway}</Text>
        <Text dimColor>  ·  tools </Text>
        <Text>{tools}</Text>
      </Box>
      {adsKnown && (
        <Box>
          <Text dimColor>ads </Text>
          <Text color={adsOn ? "green" : undefined}>{adsOn ? "on" : "off"}</Text>
          {adsOn && adPrefs!.dailyImpressionLimit ? (
            <>
              <Text dimColor>  ·  daily cap </Text>
              <Text>{adPrefs!.dailyImpressionLimit}</Text>
            </>
          ) : null}
          {typeof adAvailableUsd === "number" && (
            <>
              <Text dimColor>  ·  promo credit </Text>
              <Text>${adAvailableUsd.toFixed(3)}</Text>
            </>
          )}
        </Box>
      )}
      <Box marginTop={1} flexDirection="column">
        {TIPS.map((tip) => (
          <Box key={tip.key}>
            <Text color={theme.accent}>{tip.key.padEnd(14)}</Text>
            <Text dimColor>{tip.hint}</Text>
          </Box>
        ))}
      </Box>
    </Box>
  );
};
