import process from "node:process";
import { chmod, rm, writeFile } from "node:fs/promises";
import { AUTH_FILE } from "../utils/paths.js";
import { readJson, ensureHome } from "./storage.js";

export async function getApiKey(): Promise<string> {
  if (process.env.INFRENCEX_API_KEY) return process.env.INFRENCEX_API_KEY;
  const auth = await readJson<{ api_key?: string }>(AUTH_FILE, {});
  return auth.api_key ?? "";
}

export async function saveApiKey(key: string, gateway: string): Promise<void> {
  await ensureHome();
  await writeFile(AUTH_FILE, `${JSON.stringify({ api_key: key, gateway }, null, 2)}\n`, { mode: 0o600 });
  await chmod(AUTH_FILE, 0o600);
}

export async function clearApiKey(): Promise<void> {
  await rm(AUTH_FILE, { force: true });
}

const CTRL_C = String.fromCharCode(3);
const BACKSPACE = String.fromCharCode(127);

export async function readSecret(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) {
    let value = "";
    for await (const chunk of process.stdin) value += String(chunk);
    return value.trim();
  }
  process.stdout.write(prompt);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  let value = "";
  return new Promise<string>((resolve, reject) => {
    const cleanup = () => {
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdin.off("data", onData);
    };
    const onData = (chunk: Buffer) => {
      const text = String(chunk);
      if (text === CTRL_C) {
        cleanup();
        reject(new Error("Cancelled."));
      } else if (text === "\r" || text === "\n") {
        cleanup();
        process.stdout.write("\n");
        resolve(value.trim());
      } else if (text === BACKSPACE) {
        value = value.slice(0, -1);
      } else {
        value += text;
      }
    };
    process.stdin.on("data", onData);
  });
}
