import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { HOME_DIR, SESSION_DIR } from "../utils/paths.js";
import { parseToml } from "../utils/text.js";

export async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch (error: any) {
    if (error?.code === "ENOENT") return fallback;
    throw error;
  }
}

export async function readToml(file: string): Promise<Record<string, string | number | boolean>> {
  try {
    return parseToml(await readFile(file, "utf8"));
  } catch (error: any) {
    if (error?.code === "ENOENT") return {};
    throw error;
  }
}

export async function writeToml(file: string, record: Record<string, string | number | boolean>): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const lines = Object.entries(record).map(([key, value]) => {
    if (typeof value === "string") return `${key} = ${JSON.stringify(value)}`;
    return `${key} = ${String(value)}`;
  });
  await writeFile(file, lines.join("\n") + "\n", { mode: 0o600 });
}

export async function ensureHome(): Promise<void> {
  await mkdir(HOME_DIR, { recursive: true, mode: 0o700 });
  await mkdir(SESSION_DIR, { recursive: true, mode: 0o700 });
}
