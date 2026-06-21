// Windows / PowerShell safety helpers.
//
// We do not literally rewrite commands; the agent owns the wording.
// What this module does:
//
//   - detect that we're on Windows (CMD or PowerShell session)
//   - normalize Windows paths for permission rule matching (backslash
//     → forward slash, lowercase drive letter, trim trailing dot/space)
//   - classify dangerous PowerShell commands so the run_command tool
//     can refuse without a hand-rolled blocklist
//   - expose a clipboard-safe write helper that avoids passing copy
//     contents through process argv

import { spawn } from "node:child_process";

export function isWindows(): boolean {
  return process.platform === "win32";
}

export function shellKind(): "cmd" | "powershell" | "pwsh" | "bash" | "zsh" | "sh" | "unknown" {
  const ps = process.env.PSModulePath;
  if (ps && isWindows()) return process.env.POWERSHELL_DISTRIBUTION_CHANNEL?.includes("PowerShell") ? "pwsh" : "powershell";
  const shell = (process.env.SHELL ?? "").toLowerCase();
  if (shell.endsWith("/bash")) return "bash";
  if (shell.endsWith("/zsh"))  return "zsh";
  if (shell.endsWith("/sh"))   return "sh";
  if (isWindows()) return "cmd";
  return "unknown";
}

export function normalizeWindowsPath(input: string): string {
  if (!input) return input;
  let value = input.replace(/\\/g, "/");
  // Lowercase drive letter so "C:/Users/x" and "c:/users/x" match.
  if (/^[A-Za-z]:\//.test(value)) {
    value = value[0]!.toLowerCase() + value.slice(1);
  }
  // Trim trailing dot or space — Windows resolves "foo.txt." to
  // "foo.txt"; permission rules should match either form.
  value = value.replace(/[. ]+$/, "");
  return value;
}

const POWERSHELL_DANGER = [
  // remove items recursively
  /Remove-Item\b[^|]*-Recurse\b/i,
  /\brm\b\s+-r\b/i,
  /\bri\b\s+-r\b/i,
  // unrestricted execution policy change
  /Set-ExecutionPolicy\s+(?:Unrestricted|Bypass)/i,
  // schedule jobs / scheduled tasks creation w/o approval
  /Register-ScheduledTask\b/i,
  /New-ScheduledTaskAction\b/i,
  // download-and-execute
  /Invoke-WebRequest\b[^|]*\|\s*(?:Invoke-Expression|IEX)/i,
  /Invoke-Expression\s*\(\s*Invoke-WebRequest\b/i,
  /IEX\s*\(\s*New-Object\s+Net\.WebClient\)/i,
  // disable defender / firewall
  /Set-MpPreference\s+-DisableRealtimeMonitoring\s+\$true/i,
  /Disable-NetFirewallProfile\b/i,
  // hard format / disk wipe
  /Format-Volume\b/i,
  /Clear-Disk\b/i,
];

export interface DangerHit {
  rule: string;
  reason: string;
}

export function classifyPowerShellCommand(command: string): DangerHit | null {
  for (const re of POWERSHELL_DANGER) {
    if (re.test(command)) {
      return {
        rule: re.source,
        reason: "matches a documented dangerous PowerShell pattern",
      };
    }
  }
  return null;
}

// PowerShell version detection. We probe both `pwsh` (cross-platform
// 7+) and `powershell` (Windows-bundled 5.x) and prefer pwsh.
export async function detectPowerShell(): Promise<{ binary: "pwsh" | "powershell" | null; version: string | null }> {
  for (const binary of ["pwsh", "powershell"] as const) {
    const version = await new Promise<string | null>((resolve) => {
      const child = spawn(binary, ["-NoLogo", "-NonInteractive", "-Command", "$PSVersionTable.PSVersion.ToString()"], { stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
      child.stdout.on("data", (chunk) => (out += chunk.toString()));
      child.on("close", () => { clearTimeout(timer); resolve(out.trim() || null); });
      child.on("error", () => { clearTimeout(timer); resolve(null); });
    });
    if (version) return { binary, version };
  }
  return { binary: null, version: null };
}

// Clipboard-safe write: avoid placing the clipboard payload on argv
// (where any local user can see it via `ps`). Instead we feed via
// stdin to clip.exe (Windows) / pbcopy / xclip.
export async function safeClipboardWrite(text: string): Promise<{ ok: boolean; message: string }> {
  let binary: string;
  let args: string[] = [];
  if (isWindows()) { binary = "clip.exe"; }
  else if (process.platform === "darwin") { binary = "pbcopy"; }
  else { binary = "xclip"; args = ["-selection", "clipboard"]; }
  return new Promise((resolve) => {
    const child = spawn(binary, args, { stdio: ["pipe", "ignore", "ignore"] });
    const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, message: code === 0 ? "ok" : `${binary} exited ${code}` });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ ok: false, message: `${binary} not available: ${error.message}` });
    });
    child.stdin.end(text);
  });
}
