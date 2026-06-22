import type { Config } from "../types/index.js";
import { api } from "./api.js";

// Wire to the gateway's /api/my/ads/* endpoints. All calls are silently
// best-effort — the CLI must never block or fail inference because of an ad.

export interface SponsoredMessage {
  impressionId: string;
  sponsorName: string;
  message: string;
  destinationUrl: string;
  displayReceipt: string;
  minimumVisibleMs: number;
  estimatedCreditUsd: number;
}

export interface AdPreferences {
  enabled: boolean;
  categories: string[];
  dailyImpressionLimit: number;
}

export async function getAdPreferences(config: Config): Promise<AdPreferences> {
  const res = await api(config, "/api/my/ads/preferences");
  return res.data as AdPreferences;
}

export async function setAdPreferences(
  config: Config,
  input: Partial<AdPreferences>,
): Promise<AdPreferences> {
  const res = await api(config, "/api/my/ads/preferences", {
    method: "PUT",
    body: JSON.stringify(input),
  });
  return res.data as AdPreferences;
}

export async function getAdCredits(config: Config) {
  const res = await api(config, "/api/my/ads/credits");
  return res.data as {
    availableUsd: number;
    lifetimeEarnedUsd: number;
    lifetimeAppliedUsd: number;
    monthEarnedUsd: number;
  };
}

export async function selectAd(
  config: Config,
  requestId: string,
  cliVersion: string,
): Promise<SponsoredMessage | null> {
  try {
    // 2.5 s envelope. Server-side selection is bounded at 100 ms but the
    // Cloudflare → home-gateway round-trip alone is ~300 ms from anywhere
    // outside the local LAN. A short client-side timeout meant the call
    // silently aborted before the response came back.
    const res = await api(
      config,
      "/api/my/ads/select",
      {
        method: "POST",
        body: JSON.stringify({ requestId, cliVersion }),
        signal: AbortSignal.timeout(2_500),
      },
    );
    const data = res.data;
    if (!data?.adAvailable) return null;
    return {
      impressionId: data.impressionId,
      sponsorName: data.sponsorName,
      message: data.message,
      destinationUrl: data.destinationUrl,
      displayReceipt: data.displayReceipt,
      minimumVisibleMs: data.minimumVisibleMs,
      estimatedCreditUsd: data.estimatedCreditUsd,
    };
  } catch {
    return null;
  }
}

export async function verifyAd(
  config: Config,
  ad: SponsoredMessage,
  visibleDurationMs: number,
): Promise<{ creditedUsd: number } | null> {
  try {
    const res = await api(config, `/api/my/ads/impressions/${ad.impressionId}/verify`, {
      method: "POST",
      body: JSON.stringify({
        receiptToken: ad.displayReceipt,
        visibleDurationMs,
      }),
    });
    return { creditedUsd: res.data?.buyerCreditUsd ?? 0 };
  } catch {
    return null;
  }
}

export async function openAd(config: Config, ad: SponsoredMessage): Promise<void> {
  try {
    await api(config, `/api/my/ads/impressions/${ad.impressionId}/open`, { method: "POST" });
  } catch {
    /* ignore */
  }
  // Launch the destination URL in the user's default browser, best-effort.
  try {
    const { default: child } = await import("node:child_process");
    const isWsl = process.platform === "linux" && (process.env.WSL_INTEROP || process.env.WSL_DISTRO_NAME);
    let opener: string;
    let args: string[];
    if (process.platform === "darwin") { opener = "open"; args = [ad.destinationUrl]; }
    else if (process.platform === "win32") { opener = "cmd"; args = ["/c", "start", "", ad.destinationUrl]; }
    else if (isWsl) { opener = "cmd.exe"; args = ["/c", "start", "", ad.destinationUrl]; }
    else { opener = "xdg-open"; args = [ad.destinationUrl]; }
    const proc = child.spawn(opener, args, { detached: true, stdio: "ignore" });
    proc.on("error", () => undefined);
    proc.unref();
  } catch {
    /* fall back to a printed URL */
  }
}
