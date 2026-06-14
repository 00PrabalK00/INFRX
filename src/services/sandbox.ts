import { access } from "node:fs/promises";
import { spawn } from "node:child_process";
import process from "node:process";
import type { Config } from "../types/index.js";
import { MAX_TOOL_OUTPUT } from "../utils/paths.js";
import { trimOutput } from "../utils/text.js";

export function commandNeedsEscalation(command: string): boolean {
  return /(^|\s)(sudo|ssh|scp|curl|wget|nc|ncat|telnet)\b|git\s+(push|pull|fetch)\b|npm\s+(install|publish)\b|pnpm\s+(install|publish)\b|yarn\s+(add|install|publish)\b|pip\s+install\b|cargo\s+install\b|>\s*\/|\/dev\/|\/proc\/|\/sys\//i.test(command);
}

export function commandLooksDangerous(command: string): boolean {
  return /\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r)\b|\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f|checkout\s+--)\b|\bmkfs\b|\bdd\s+if=|\bshutdown\b|\breboot\b/i.test(command);
}

export interface RunProcessOptions {
  cwd: string;
  timeout: number;
}

export async function runProcess(command: string, args: string[], options: RunProcessOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, NO_COLOR: "1" },
      shell: false,
      windowsHide: true,
    });
    let output = "";
    let killedForOutput = false;
    const append = (chunk: Buffer) => {
      output += chunk.toString();
      if (output.length > MAX_TOOL_OUTPUT * 2) {
        killedForOutput = true;
        child.kill("SIGTERM");
      }
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    child.on("error", reject);
    const timer = setTimeout(() => child.kill("SIGTERM"), options.timeout);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const suffix = killedForOutput ? "[command stopped: output limit exceeded]" : `[exit ${code ?? signal ?? 1}]`;
      resolve(trimOutput(`${output}\n${suffix}`.trim()));
    });
  });
}

export async function sandboxedCommand(
  config: Config,
  command: string,
  timeout: number,
  escalated: boolean,
): Promise<string> {
  if (config.sandbox_mode === "danger-full-access" || escalated) {
    return runProcess("/bin/bash", ["-lc", command], { cwd: config.workspace, timeout });
  }
  try {
    await access("/usr/bin/bwrap");
  } catch {
    throw new Error("bubblewrap is required for sandboxed commands on Linux. Use danger-full-access only in an isolated environment.");
  }
  const args = [
    "--die-with-parent",
    "--new-session",
    "--unshare-net",
    "--ro-bind", "/", "/",
    "--dev", "/dev",
    "--proc", "/proc",
    "--tmpfs", "/tmp",
  ];
  if (config.sandbox_mode === "workspace-write") args.push("--bind", config.workspace, config.workspace);
  else args.push("--ro-bind", config.workspace, config.workspace);
  args.push("--chdir", config.workspace, "/bin/bash", "-lc", command);
  return runProcess("/usr/bin/bwrap", args, { cwd: config.workspace, timeout });
}
