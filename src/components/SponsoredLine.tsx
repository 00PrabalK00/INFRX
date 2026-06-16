import React from "react";
import { Box, Text } from "ink";
import type { SponsoredMessage } from "../services/adClient.js";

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
  if (!ad) return null;
  const message = ad.message.length > 100 ? `${ad.message.slice(0, 97)}...` : ad.message;
  return (
    <Box paddingX={1} marginTop={0} flexDirection="column">
      <Box>
        <Text dimColor>Sponsored: </Text>
        <Text>{message}</Text>
        <Text dimColor> | Press </Text>
        <Text bold>o</Text>
        <Text dimColor> to open</Text>
      </Box>
      {earnedUsd && earnedUsd > 0 ? (
        <Text dimColor>You earned ${earnedUsd.toFixed(3)} in sponsored inference credit.</Text>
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
