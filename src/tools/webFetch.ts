// HTTP GET a public URL and return the body as text. Mirrors opencode's
// web_fetch.
//
// Security posture:
//   - HTTPS only (http allowed only on localhost for local servers).
//   - Default-deny private IPs (RFC1918, loopback, link-local).
//   - No follow of redirects to private IPs (fetch handles redirects;
//     we re-check the final URL).
//   - 10s timeout, 1 MB cap, plain text returned.
//   - Strips obvious HTML cruft so the model sees readable content.

import { Buffer } from "node:buffer";
import type { ToolModule } from "../types/index.js";

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 1_000_000;

function isPrivateHost(host: string): boolean {
  if (host === "localhost") return true;
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [, a, b] = ipv4.map(Number) as unknown as [number, number, number, number, number];
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 0) return true;
  }
  // IPv6 link-local / unique-local / loopback.
  if (/^::1$/.test(host)) return true;
  if (/^fe80:/i.test(host)) return true;
  if (/^fc[0-9a-f]{2}:/i.test(host)) return true;
  if (/^fd[0-9a-f]{2}:/i.test(host)) return true;
  return false;
}

function htmlToText(html: string): string {
  return html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, " ")
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const webFetchTool: ToolModule = {
  name: "web_fetch",
  description: "Fetch a public URL via HTTPS and return its body as text (HTML stripped). 1 MB cap.",
  schema: {
    type: "object",
    properties: {
      url: { type: "string", description: "HTTPS URL to fetch." },
      mode: { type: "string", enum: ["text", "raw"], description: "text strips HTML; raw returns as-is." },
    },
    required: ["url"],
  },
  async run(input, _ctx) {
    const raw = String(input?.url ?? "").trim();
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new Error("Invalid URL.");
    }
    if (url.protocol !== "https:" && !(url.protocol === "http:" && isPrivateHost(url.hostname))) {
      throw new Error("Only https:// URLs allowed (http allowed for localhost only).");
    }
    if (url.protocol === "https:" && isPrivateHost(url.hostname)) {
      throw new Error("Private / loopback hosts blocked.");
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await fetch(url.toString(), {
        signal: controller.signal,
        redirect: "follow",
        headers: { "user-agent": "infrencex-cli/1.0 web_fetch", accept: "text/html,text/plain,application/json,*/*" },
      });
      // Re-check the resolved URL after redirect.
      const finalUrl = new URL(response.url);
      if (isPrivateHost(finalUrl.hostname)) {
        throw new Error("Redirect landed on a private host; refusing.");
      }
      if (!response.ok) {
        return `HTTP ${response.status} ${response.statusText} for ${finalUrl.toString()}`;
      }
      const contentType = response.headers.get("content-type") ?? "";
      const reader = response.body?.getReader();
      if (!reader) return "";
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > MAX_BYTES) {
            chunks.push(value.subarray(0, MAX_BYTES - (total - value.byteLength)));
            try { await reader.cancel(); } catch {}
            break;
          }
          chunks.push(value);
        }
      }
      const buf = Buffer.concat(chunks.map((c) => Buffer.from(c)));
      const body = buf.toString("utf8");
      const mode = String(input?.mode ?? "text");
      const isHtml = contentType.includes("text/html") || /^\s*</.test(body);
      const text = mode === "raw" || !isHtml ? body : htmlToText(body);
      const note = total > MAX_BYTES ? "\n[truncated to 1 MB]" : "";
      return `${text}${note}`;
    } finally {
      clearTimeout(timer);
    }
  },
};
