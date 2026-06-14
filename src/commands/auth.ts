import process from "node:process";
import { spawn } from "node:child_process";
import type { CommandModule } from "../types/index.js";
import { api } from "../services/api.js";
import { getApiKey, readSecret, saveApiKey, clearApiKey } from "../services/auth.js";
import { pollDeviceLogin, startDeviceLogin } from "../bridge/device.js";

function openInBrowser(url: string): void {
  const opener =
    process.platform === "darwin" ? "open" :
    process.platform === "win32" ? "cmd" :
    "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(opener, args, { detached: true, stdio: "ignore", windowsHide: true });
    child.unref();
  } catch {
    // Fall through; the URL is also printed.
  }
}

async function deviceFlow(config: { gateway: string }, withSecretSave: (secret: string) => Promise<void>): Promise<void> {
  const start = await startDeviceLogin(config as any);
  console.log("");
  console.log(`Open this URL in your browser to approve sign-in:`);
  console.log(`  ${start.approveUrl}`);
  console.log("");
  console.log(`Verification code: ${start.userCode}`);
  console.log(`(opening browser automatically, or paste the URL)`);
  openInBrowser(start.approveUrl);

  const intervalMs = 2_000;
  const deadline = Date.now() + start.expiresIn * 1000;
  process.stderr.write("waiting for approval");
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    process.stderr.write(".");
    const result = await pollDeviceLogin(config as any, start.code).catch(() => null);
    if (!result) continue;
    if (result.status === "approved" && result.apiKey?.secret) {
      process.stderr.write("\n");
      await withSecretSave(result.apiKey.secret);
      console.log(`Logged in as ${result.apiKey.name}.`);
      return;
    }
    if (result.status === "denied") {
      process.stderr.write("\n");
      throw new Error("Sign-in was denied in the browser.");
    }
    if (result.status === "expired") {
      process.stderr.write("\n");
      throw new Error("Verification code expired. Run `infrencex login` again.");
    }
  }
  process.stderr.write("\n");
  throw new Error("Verification timed out. Run `infrencex login` again.");
}

export const loginCommand: CommandModule = {
  name: "login",
  description: "Sign in via the browser (default) or paste an ix_live_ key with --with-api-key.",
  usage: "infrencex login [--with-api-key | status]",
  async run(ctx) {
    if (ctx.positional[1] === "status") {
      const apiKey = await getApiKey();
      if (!apiKey) return console.log("Logged out.");
      try {
        const result = await api(ctx.config, "/v1/key");
        return console.log(`Logged in: ${result.data.prefix} (${result.data.name})\nGateway: ${ctx.config.gateway}`);
      } catch (error: any) {
        return console.log(`Cached key is not valid: ${error.message}`);
      }
    }
    if (ctx.options.with_api_key) {
      const key = await readSecret("InfrenceX API key: ");
      if (!key.startsWith("ix_live_")) throw new Error("Expected an InfrenceX platform key beginning with ix_live_.");
      const previous = process.env.INFRENCEX_API_KEY;
      process.env.INFRENCEX_API_KEY = key;
      try {
        const result = await api(ctx.config, "/v1/key");
        await saveApiKey(key, ctx.config.gateway);
        console.log(`Logged in as ${result.data.name} (${result.data.prefix}).`);
      } finally {
        if (previous === undefined) delete process.env.INFRENCEX_API_KEY;
        else process.env.INFRENCEX_API_KEY = previous;
      }
      return;
    }
    // Default: device-flow browser login (fast, no copy/paste).
    await deviceFlow(ctx.config, async (secret) => {
      await saveApiKey(secret, ctx.config.gateway);
    });
  },
};

export const logoutCommand: CommandModule = {
  name: "logout",
  description: "Delete cached credentials.",
  async run() {
    await clearApiKey();
    console.log("Logged out.");
  },
};
