import { spawn } from "node:child_process";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// Computer-use service.
//
// Real OS-level click / type / screenshot. Disabled by default because
// it can interact with anything on the user's machine, including
// passwords, banking sessions, and any open admin tool. Opt in by
// setting INFRENCEX_GUI=1 (boot env) — once enabled, the tools that
// wrap this module become callable; otherwise they refuse with a
// clear message.
//
// We avoid pulling in native bindings (robotjs, nut-tree) directly so
// the CLI stays portable. Instead we shell out to platform-native
// helpers that ship with each OS:
//
//   macOS  : `cliclick` (brew install cliclick) + `screencapture`
//   linux  : `xdotool` + `import` (ImageMagick) or `grim` on Wayland
//   win32  : PowerShell + .NET System.Windows.Forms.SendKeys (for typing)
//            + `Get-Clipboard` etc.
//
// If a helper isn't on PATH, the calls return a structured "missing
// dependency" message so the agent can ask the user to install it.

export function isEnabled(): boolean {
  return process.env.INFRENCEX_GUI === "1";
}

function ensureEnabled(): void {
  if (!isEnabled()) {
    throw new Error("computer-use is disabled. Restart with INFRENCEX_GUI=1 to enable click/type/screenshot.");
  }
}

interface ExecResult { code: number; stdout: string; stderr: string }

function exec(cmd: string, args: string[], timeoutMs = 15_000): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (chunk) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk) => (stderr += chunk.toString()));
    child.on("close", (code) => { clearTimeout(timer); resolve({ code: typeof code === "number" ? code : -1, stdout, stderr }); });
    child.on("error", (error) => { clearTimeout(timer); resolve({ code: -1, stdout, stderr: error.message }); });
  });
}

export async function screenshot(savePath?: string): Promise<{ ok: boolean; path?: string; error?: string }> {
  ensureEnabled();
  const tmp = savePath ?? path.join(await mkdtemp(path.join(os.tmpdir(), "infrencex-shot-")), "screen.png");
  if (process.platform === "darwin") {
    const result = await exec("screencapture", ["-x", tmp]);
    return result.code === 0 ? { ok: true, path: tmp } : { ok: false, error: result.stderr };
  }
  if (process.platform === "win32") {
    const ps = [
      "Add-Type -AssemblyName System.Windows.Forms,System.Drawing;",
      "$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen;",
      "$bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height);",
      "$g = [System.Drawing.Graphics]::FromImage($bmp);",
      "$g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size);",
      `$bmp.Save('${tmp.replace(/'/g, "''")}');`,
    ].join("");
    const result = await exec("powershell", ["-NoLogo", "-NonInteractive", "-Command", ps], 20_000);
    return result.code === 0 ? { ok: true, path: tmp } : { ok: false, error: result.stderr };
  }
  // Linux: prefer `grim` (Wayland), fall back to `import` (X11).
  const grim = await exec("grim", [tmp]);
  if (grim.code === 0) return { ok: true, path: tmp };
  const im = await exec("import", ["-window", "root", tmp]);
  return im.code === 0 ? { ok: true, path: tmp } : { ok: false, error: grim.stderr || im.stderr || "no grim/import on PATH" };
}

export async function click(x: number, y: number, button: "left" | "right" | "middle" = "left", double = false): Promise<{ ok: boolean; error?: string }> {
  ensureEnabled();
  if (process.platform === "darwin") {
    const prefix = button === "right" ? "rc" : button === "middle" ? "mc" : (double ? "dc" : "c");
    const result = await exec("cliclick", [`${prefix}:${x},${y}`]);
    return result.code === 0 ? { ok: true } : { ok: false, error: result.stderr || "cliclick failed (brew install cliclick)" };
  }
  if (process.platform === "win32") {
    const buttonValue = button === "right" ? 0x0008 | 0x0010 : button === "middle" ? 0x0020 | 0x0040 : 0x0002 | 0x0004;
    const ps = [
      "Add-Type @'",
      "using System; using System.Runtime.InteropServices;",
      "public static class M { [DllImport(\"user32.dll\")] public static extern bool SetCursorPos(int X, int Y);",
      "[DllImport(\"user32.dll\")] public static extern void mouse_event(uint dwFlags,int dx,int dy,int dwData,IntPtr ext); }",
      "'@;",
      `[M]::SetCursorPos(${x|0}, ${y|0});`,
      `[M]::mouse_event(${buttonValue}, 0, 0, 0, [IntPtr]::Zero);`,
      double ? `[M]::mouse_event(${buttonValue}, 0, 0, 0, [IntPtr]::Zero);` : "",
    ].join("");
    const result = await exec("powershell", ["-NoLogo", "-NonInteractive", "-Command", ps]);
    return result.code === 0 ? { ok: true } : { ok: false, error: result.stderr };
  }
  const args = ["mousemove", String(x | 0), String(y | 0), "click", button === "right" ? "3" : button === "middle" ? "2" : "1"];
  if (double) args.push("--repeat", "2");
  const result = await exec("xdotool", args);
  return result.code === 0 ? { ok: true } : { ok: false, error: result.stderr || "no xdotool on PATH" };
}

export async function type(text: string): Promise<{ ok: boolean; error?: string }> {
  ensureEnabled();
  if (process.platform === "darwin") {
    const result = await exec("cliclick", [`t:${text}`]);
    return result.code === 0 ? { ok: true } : { ok: false, error: result.stderr || "cliclick failed" };
  }
  if (process.platform === "win32") {
    // SendKeys interprets {, }, +, ^, %, ~. Escape them.
    const escaped = text.replace(/([{}+^%~()])/g, "{$1}");
    const ps = `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('${escaped.replace(/'/g, "''")}');`;
    const result = await exec("powershell", ["-NoLogo", "-NonInteractive", "-Command", ps]);
    return result.code === 0 ? { ok: true } : { ok: false, error: result.stderr };
  }
  const result = await exec("xdotool", ["type", "--delay", "10", text]);
  return result.code === 0 ? { ok: true } : { ok: false, error: result.stderr || "no xdotool on PATH" };
}

export async function openApp(target: string): Promise<{ ok: boolean; error?: string }> {
  ensureEnabled();
  let opener: string;
  if (process.platform === "darwin") opener = "open";
  else if (process.platform === "win32") opener = "start";
  else opener = "xdg-open";
  const result = await exec(opener, [target]);
  return result.code === 0 ? { ok: true } : { ok: false, error: result.stderr };
}

// Disk-level layout debugging helper. We don't ship a window-manager
// integration; instead the agent screenshots, compares against a
// baseline, and emits a diff path.
export async function diffScreenshots(baselinePath: string, currentPath: string, outPath?: string): Promise<{ ok: boolean; path?: string; error?: string }> {
  ensureEnabled();
  const target = outPath ?? path.join(await mkdtemp(path.join(os.tmpdir(), "infrencex-shot-")), "diff.png");
  // ImageMagick `compare` is cross-platform and ships in most CI envs.
  const result = await exec("compare", [baselinePath, currentPath, target], 30_000);
  if (result.code === 0 || result.code === 1) {
    // 0 = identical, 1 = differences found (still produces output)
    return { ok: true, path: target };
  }
  return { ok: false, error: result.stderr || "ImageMagick `compare` not on PATH" };
}

export async function tempPath(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), "infrencex-gui-"));
}

void readFile;
void writeFile;
void rm;
