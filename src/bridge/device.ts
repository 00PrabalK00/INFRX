import type { Config } from "../types/index.js";

export interface DeviceStart {
  code: string;
  userCode: string;
  approveUrl: string;
  expiresIn: number;
}

export interface DevicePoll {
  status: "pending" | "approved" | "denied" | "expired";
  apiKey?: { id: string; name: string; secret: string };
}

async function rawFetch(config: Config, route: string, init?: RequestInit): Promise<any> {
  const response = await fetch(`${String(config.gateway).replace(/\/$/, "")}${route}`, {
    ...init,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  let body: any = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { error: { message: text || `HTTP ${response.status}` } };
  }
  if (!response.ok) {
    const error = new Error(body.error?.message ?? `HTTP ${response.status}`) as Error & { status?: number };
    error.status = response.status;
    throw error;
  }
  return body;
}

export async function startDeviceLogin(config: Config): Promise<DeviceStart> {
  const result = await rawFetch(config, "/api/cli/device", { method: "POST" });
  return result.data as DeviceStart;
}

export async function pollDeviceLogin(config: Config, code: string): Promise<DevicePoll> {
  const result = await rawFetch(config, `/api/cli/device/poll/${encodeURIComponent(code)}`);
  return result.data as DevicePoll;
}
