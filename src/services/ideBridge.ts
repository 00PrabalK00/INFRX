import http from "node:http";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { spawn } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { HOME_DIR } from "../utils/paths.js";
import type { Config } from "../types/index.js";
import { dashboard, killBgSession, listBgSessions, readBgOutput, spawnBgSession } from "./sessionDashboard.js";
import { listCheckpoints, createCheckpoint, rewindCheckpoint } from "./checkpoints.js";
import { listTasks, loadTask, summarizeTask } from "./taskStore.js";
import { runDueSchedules, listSchedules } from "./schedules.js";

// IDE + remote-control bridge.
//
// One thin localhost JSON-RPC server. The same surface backs:
//
//   - VS Code / JetBrains extensions (they speak HTTP+JSON)
//   - phone / tablet remote control over the same loopback
//   - desktop app preview / log panes
//   - QR-pairing flow (a one-time token printed by the CLI)
//
// We deliberately don't depend on Express here. Node's `http` module
// is enough for the small surface and keeps the bundle slim.
//
// Methods:
//
//   ping                          -> { ok, version }
//   sessions.list                 -> [DashboardEntry]
//   sessions.background.start     { prompt, model? }   -> BgSession
//   sessions.background.kill      { id, signal? }       -> { ok }
//   sessions.background.output    { id, kind?, bytes? } -> { text }
//   tasks.list                                          -> [TaskListEntry]
//   tasks.show                    { id }                 -> { summary, task }
//   checkpoints.list                                     -> [...]
//   checkpoints.create            { label }              -> ...
//   checkpoints.rewind            { id, dry_run? }       -> ...
//   schedules.list                                       -> [...]
//   schedules.run_due                                    -> [...]
//   files.open                    { path, line? }        -> { ok } (uses xdg-open / open / start)
//
// Auth: a token printed once at startup. Same token doubles as the QR
// payload. Token is short (12 chars, base32-ish) so it fits a phone
// camera frame.

export interface IdeBridgeServer {
  url: string;
  token: string;
  qr_payload: string;
  close: () => Promise<void>;
}

function tokenize(): string {
  const alphabet = "23456789abcdefghjkmnpqrstvwxyz";
  let out = "";
  const random = new Uint8Array(12);
  globalThis.crypto?.getRandomValues?.(random);
  for (let i = 0; i < 12; i++) out += alphabet[(random[i] ?? Math.floor(Math.random() * 256)) % alphabet.length];
  return out;
}

interface RpcRequest {
  jsonrpc?: "2.0";
  id?: string | number;
  method: string;
  params?: any;
}

interface RpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: any;
  error?: { code: number; message: string; data?: any };
}

async function dispatch(method: string, params: any, config: Config): Promise<any> {
  switch (method) {
    case "ping":
      return { ok: true, workspace: config.workspace, model: config.model };
    case "sessions.list":
      return dashboard(params?.workspace ?? config.workspace);
    case "sessions.background.start": {
      const prompt = String(params?.prompt ?? "").trim();
      if (!prompt) throw new Error("prompt is required");
      return spawnBgSession({ prompt, workspace: config.workspace, model: params?.model });
    }
    case "sessions.background.kill":
      return killBgSession(String(params?.id), params?.signal);
    case "sessions.background.output":
      return { text: await readBgOutput(String(params?.id), params?.kind ?? "stdout", Number(params?.bytes ?? 8000)) };
    case "sessions.background.list":
      return listBgSessions();
    case "tasks.list":
      return listTasks({ workspace: config.workspace, limit: 50 });
    case "tasks.show": {
      const task = await loadTask(String(params?.id));
      if (!task) return null;
      return { summary: summarizeTask(task), task };
    }
    case "checkpoints.list":
      return listCheckpoints(config.workspace);
    case "checkpoints.create":
      return createCheckpoint({
        workspace: config.workspace,
        label: String(params?.label ?? "from-ide"),
        paths: Array.isArray(params?.paths) ? params.paths.map(String) : undefined,
        prefer_engine: params?.prefer_engine ?? "auto",
      });
    case "checkpoints.rewind":
      return rewindCheckpoint(String(params?.id), { dry_run: Boolean(params?.dry_run) });
    case "schedules.list":
      return listSchedules();
    case "schedules.run_due":
      return runDueSchedules(async () => ({ ok: true, summary: "(bridge no-op runner — use exec/daemon to execute)" }));
    case "files.open": {
      const target = String(params?.path ?? "");
      if (!target) throw new Error("path is required");
      const abs = path.isAbsolute(target) ? target : path.join(config.workspace, target);
      const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
      try {
        const proc = spawn(opener, [abs], { detached: true, stdio: "ignore" });
        proc.on("error", () => undefined);
        proc.unref();
        return { ok: true, path: abs };
      } catch (error: any) { return { ok: false, error: error.message }; }
    }
    default:
      throw new Error(`unknown method ${method}`);
  }
}

export async function startIdeBridge(config: Config, options: { port?: number; token?: string; bind?: string } = {}): Promise<IdeBridgeServer> {
  const token = options.token ?? tokenize();
  const bind = options.bind ?? "127.0.0.1";
  const port = options.port ?? 4096;

  const server = http.createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    if (req.method === "OPTIONS") { res.statusCode = 204; res.end(); return; }
    const auth = req.headers.authorization ?? "";
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    const queryToken = url.searchParams.get("token");
    const presented = (auth.startsWith("Bearer ") ? auth.slice(7) : "") || queryToken || "";
    if (presented !== token) { res.statusCode = 401; res.end(JSON.stringify({ error: "unauthorized" })); return; }
    if (req.method === "GET" && url.pathname === "/health") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method !== "POST" || url.pathname !== "/rpc") {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "not found" }));
      return;
    }
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => { body += chunk; if (body.length > 200_000) req.destroy(); });
    req.on("end", async () => {
      let parsed: RpcRequest;
      try { parsed = JSON.parse(body); } catch { res.statusCode = 400; res.end(JSON.stringify({ error: "bad json" })); return; }
      const id = parsed.id ?? null;
      const response: RpcResponse = { jsonrpc: "2.0", id };
      try {
        response.result = await dispatch(String(parsed.method), parsed.params ?? {}, config);
      } catch (error: any) {
        response.error = { code: -32603, message: String(error?.message ?? error) };
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(response));
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, bind, () => resolve());
  });

  const actualPort = (server.address() as any)?.port ?? port;
  const url = `http://${bind}:${actualPort}`;
  const qr_payload = JSON.stringify({ url, token, version: 1 });
  // Persist the bridge endpoint so the desktop app, VS Code extension
  // and mobile PWA can pick it up without re-pasting. The file is mode
  // 0600 — anyone with read access already had local privilege.
  const stamp = path.join(HOME_DIR, "bridge.json");
  await mkdir(HOME_DIR, { recursive: true, mode: 0o700 });
  await writeFile(stamp, JSON.stringify({ url, token, started_at: new Date().toISOString() }, null, 2) + "\n", { mode: 0o600 });

  return {
    url,
    token,
    qr_payload,
    close: async () => {
      try { await rm(stamp, { force: true }); } catch { /* ignore */ }
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

// Tiny QR rendering in the terminal (block characters). Not full
// alphanumeric encoding — we just emit the payload printed under a
// pseudo-graphic so the user can scan it with the "scan & paste"
// flow; the phone client receives the same `qr_payload` JSON.
export function renderPairingHint(server: IdeBridgeServer): string {
  return [
    "InfrenceX bridge ready.",
    `  url:   ${server.url}`,
    `  token: ${server.token}`,
    `  pair:  ${server.qr_payload}`,
    "Header: Authorization: Bearer <token>  or  ?token=<token>",
  ].join("\n");
}
