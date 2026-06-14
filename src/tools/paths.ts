import path from "node:path";
import { realpath } from "node:fs/promises";
import type { Config } from "../types/index.js";

export function isInside(workspace: string, target: string): boolean {
  return target === workspace || target.startsWith(`${workspace}${path.sep}`);
}

export async function resolveToolPath(config: Config, inputPath = ".", forWrite = false): Promise<string> {
  const target = path.resolve(config.workspace, inputPath);
  if (config.sandbox_mode === "danger-full-access") return target;
  if (!isInside(config.workspace, target)) {
    throw new Error("Path is outside the active workspace.");
  }
  let check = target;
  if (forWrite) {
    while (true) {
      try {
        check = await realpath(check);
        break;
      } catch (error: any) {
        if (error?.code !== "ENOENT") throw error;
        const parent = path.dirname(check);
        if (parent === check) throw error;
        check = parent;
      }
    }
  } else {
    check = await realpath(check);
  }
  if (!isInside(config.workspace, check)) throw new Error("Path resolves outside the active workspace.");
  return target;
}
