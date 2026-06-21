import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";

// Voice input + push-to-talk.
//
// Captures audio from the default microphone, sends it to an STT
// endpoint, returns the transcript. Like computer-use, this is opt-in
// because microphones are sensitive: set INFRENCEX_VOICE=1 to enable.
//
// Recording backends (auto-detected):
//
//   macOS / Linux  : sox  (rec/sox), arecord (Linux ALSA)
//   Windows        : PowerShell MediaCapture (not implemented here)
//
// STT backend: POST multipart/form-data to ${INFRENCEX_GATEWAY}/api/stt
// with the captured file. Gateway routes to whichever provider is
// configured (Whisper, Deepgram, etc).

import type { Config } from "../types/index.js";

export function isEnabled(): boolean {
  return process.env.INFRENCEX_VOICE === "1";
}

interface ExecResult { code: number; stderr: string }

function exec(cmd: string, args: string[], timeoutMs = 30_000): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGINT"), timeoutMs);
    child.stderr.on("data", (chunk) => (stderr += chunk.toString()));
    child.on("close", (code) => { clearTimeout(timer); resolve({ code: typeof code === "number" ? code : -1, stderr }); });
    child.on("error", (error) => { clearTimeout(timer); resolve({ code: -1, stderr: error.message }); });
  });
}

async function which(cmd: string): Promise<boolean> {
  const result = await exec(process.platform === "win32" ? "where" : "which", [cmd], 3_000);
  return result.code === 0;
}

export interface RecordedClip {
  path: string;
  format: "wav";
  duration_s: number;
}

export async function recordOnce(durationS = 6): Promise<RecordedClip> {
  if (!isEnabled()) throw new Error("voice input disabled. Restart with INFRENCEX_VOICE=1 to enable.");
  const file = path.join(os.tmpdir(), `infrencex-voice-${Date.now()}.wav`);
  if (await which("sox")) {
    const result = await exec("sox", ["-d", "-r", "16000", "-c", "1", file, "trim", "0", String(durationS)], (durationS + 5) * 1000);
    if (result.code !== 0) throw new Error(`sox failed: ${result.stderr}`);
    return { path: file, format: "wav", duration_s: durationS };
  }
  if (process.platform === "linux" && await which("arecord")) {
    const result = await exec("arecord", ["-q", "-f", "S16_LE", "-r", "16000", "-c", "1", "-d", String(durationS), file], (durationS + 5) * 1000);
    if (result.code !== 0) throw new Error(`arecord failed: ${result.stderr}`);
    return { path: file, format: "wav", duration_s: durationS };
  }
  throw new Error("no microphone backend on PATH (install sox or arecord).");
}

export async function pushToTalk(maxSeconds = 30): Promise<RecordedClip> {
  if (!isEnabled()) throw new Error("voice input disabled. Restart with INFRENCEX_VOICE=1 to enable.");
  // sox -t coreaudio with `silence` detects when the user stops talking
  // for ~1s. Falls back to fixed-duration recording if `sox` can't be
  // told to monitor silence.
  const file = path.join(os.tmpdir(), `infrencex-ptt-${Date.now()}.wav`);
  if (await which("sox")) {
    const result = await exec(
      "sox",
      ["-d", "-r", "16000", "-c", "1", file, "silence", "1", "0.2", "1%", "1", "1.0", "1%"],
      maxSeconds * 1000 + 5_000,
    );
    if (result.code === 0 || result.code === -1) return { path: file, format: "wav", duration_s: maxSeconds };
    throw new Error(`sox failed: ${result.stderr}`);
  }
  return recordOnce(Math.min(maxSeconds, 10));
}

export async function transcribe(config: Config, clip: RecordedClip): Promise<{ text: string; provider: string }> {
  const buffer = await readFile(clip.path);
  const blob = new Blob([buffer], { type: "audio/wav" });
  const form = new FormData();
  form.append("audio", blob, path.basename(clip.path));
  form.append("model", process.env.INFRENCEX_STT_MODEL ?? "default");
  const res = await fetch(`${String(config.gateway).replace(/\/$/, "")}/api/stt`, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.INFRENCEX_API_KEY ?? ""}` },
    body: form,
  });
  if (!res.ok) throw new Error(`stt gateway returned HTTP ${res.status}`);
  const parsed = (await res.json()) as { data?: { text?: string; provider?: string } };
  return {
    text: parsed.data?.text ?? "",
    provider: parsed.data?.provider ?? "gateway",
  };
}
