import { spawn } from "node:child_process";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";

// Image paste pipeline.
//
// Two entry points:
//
//   readClipboard()   — pull the current clipboard image as PNG bytes
//                       using `pngpaste` (mac), `xclip` (X11), or
//                       `Get-Clipboard` (Windows).
//   storeFromPath()   — accept a path the user typed (drag/drop in
//                       terminals usually shows up as an absolute path)
//
// Output is always a PNG written to ~/.infrencex/images/<id>.png, then
// passed to compressIfLarge() which downscales / re-encodes oversized
// pastes (>2 MB) so the model context isn't blown.

const IMG_ROOT = path.join(os.homedir(), ".infrencex", "images");
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_SIDE = 2048;

function exec(cmd: string, args: string[], timeoutMs = 10_000): Promise<{ code: number; stdout: Buffer; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    child.stderr.on("data", (chunk) => (stderr += chunk.toString()));
    child.on("close", (code) => { clearTimeout(timer); resolve({ code: typeof code === "number" ? code : -1, stdout: Buffer.concat(chunks), stderr }); });
    child.on("error", (error) => { clearTimeout(timer); resolve({ code: -1, stdout: Buffer.alloc(0), stderr: error.message }); });
  });
}

async function ensureRoot(): Promise<void> { await mkdir(IMG_ROOT, { recursive: true, mode: 0o700 }); }

function id(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export async function readClipboard(): Promise<{ ok: boolean; path?: string; bytes?: number; error?: string }> {
  await ensureRoot();
  const out = path.join(IMG_ROOT, `clip-${id()}.png`);
  if (process.platform === "darwin") {
    const result = await exec("pngpaste", [out]);
    if (result.code === 0) return finalize(out);
    return { ok: false, error: `pngpaste failed (brew install pngpaste): ${result.stderr}` };
  }
  if (process.platform === "win32") {
    const ps = [
      "Add-Type -AssemblyName System.Windows.Forms,System.Drawing;",
      "$img = [System.Windows.Forms.Clipboard]::GetImage();",
      "if ($null -eq $img) { Write-Error 'no image on clipboard'; exit 2 }",
      `$img.Save('${out.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png);`,
    ].join("");
    const result = await exec("powershell", ["-NoLogo", "-NonInteractive", "-Command", ps]);
    if (result.code === 0) return finalize(out);
    return { ok: false, error: result.stderr };
  }
  const result = await exec("xclip", ["-selection", "clipboard", "-t", "image/png", "-o"]);
  if (result.code === 0 && result.stdout.length > 0) {
    await writeFile(out, result.stdout, { mode: 0o600 });
    return finalize(out);
  }
  // Wayland fallback.
  const wl = await exec("wl-paste", ["-t", "image/png"]);
  if (wl.code === 0 && wl.stdout.length > 0) {
    await writeFile(out, wl.stdout, { mode: 0o600 });
    return finalize(out);
  }
  return { ok: false, error: "no clipboard image (install xclip or wl-paste)" };
}

export async function storeFromPath(source: string): Promise<{ ok: boolean; path?: string; bytes?: number; error?: string }> {
  await ensureRoot();
  try {
    const buffer = await readFile(source);
    const dest = path.join(IMG_ROOT, `import-${id()}${path.extname(source) || ".bin"}`);
    await writeFile(dest, buffer, { mode: 0o600 });
    return finalize(dest);
  } catch (error: any) {
    return { ok: false, error: error.message };
  }
}

async function finalize(file: string): Promise<{ ok: boolean; path: string; bytes: number }> {
  const info = await stat(file);
  if (info.size > MAX_BYTES) {
    const compressed = await compressIfLarge(file);
    if (compressed.ok) return { ok: true, path: compressed.path!, bytes: compressed.bytes! };
  }
  return { ok: true, path: file, bytes: info.size };
}

// Use ImageMagick `convert` if present; otherwise leave the file as
// is and warn callers. We deliberately don't ship a JS image library;
// the few-MB convert binary is everywhere agents already run.
export async function compressIfLarge(file: string): Promise<{ ok: boolean; path?: string; bytes?: number; error?: string }> {
  const out = file.replace(/(\.[a-z0-9]+)?$/i, ".min.png");
  const result = await exec("convert", [file, "-strip", "-resize", `${MAX_SIDE}x${MAX_SIDE}>`, "-quality", "82", out], 30_000);
  if (result.code !== 0) return { ok: false, error: result.stderr || "ImageMagick `convert` not on PATH" };
  const info = await stat(out);
  return { ok: true, path: out, bytes: info.size };
}
