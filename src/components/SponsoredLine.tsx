import React from "react";
import { Box, Text } from "ink";
import type { SponsoredMessage } from "../services/adClient.js";
import { getTheme } from "../outputStyles/themes.js";

// Single-line sponsored ad area shown between History and Input while a
// request is in flight. Driven entirely by the parent App — the ad payload
// comes from /api/my/ads/select, eligibility (TTY/CI/JSON) is gated upstream,
// and impression verification (minimum visible duration, receipt POST) is
// also App-owned so the credit tracking lines up with the real wall-clock
// time the ad was on screen.

interface Props {
  ad: SponsoredMessage | null;
  earnedUsd?: number;
}

export const SponsoredLine: React.FC<Props> = ({ ad, earnedUsd }) => {
  const theme = getTheme();
  if (!ad) return null;
  const message = ad.message.length > 140 ? `${ad.message.slice(0, 137)}...` : ad.message;
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={theme.accent} paddingX={1} marginX={1} marginBottom={1}>
      <Box>
        <Text color={theme.accent} bold>sponsored</Text>
        <Text dimColor>  ·  </Text>
        <Text bold>{ad.sponsorName}</Text>
        <Text dimColor>  ·  est. credit </Text>
        <Text>${ad.estimatedCreditUsd.toFixed(3)}</Text>
      </Box>
      <Box marginTop={0}>
        <Text>{message}</Text>
      </Box>
      <Box>
        <Text dimColor>press </Text>
        <Text color={theme.accent} bold>o</Text>
        <Text dimColor> to open  ·  </Text>
        <Text dimColor>{ad.destinationUrl}</Text>
      </Box>
      {earnedUsd && earnedUsd > 0 ? (
        <Box>
          <Text color="green">+${earnedUsd.toFixed(3)}</Text>
          <Text dimColor> sponsored inference credit applied</Text>
        </Box>
      ) : null}
    </Box>
  );
};

export function adsEligibleInCurrentEnv(): boolean {
  if (!process.stderr.isTTY) return false;
  if (process.env.CI) return false;
  if (process.env.INFRENCEX_ADS === "off") return false;
  if (process.env.INFRENCEX_OUTPUT === "json") return false;
  return true;
}
