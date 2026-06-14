import type { Config, ApiError } from "../types/index.js";
import { getApiKey } from "./auth.js";

export interface ApiOptions {
  method?: string;
  body?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export async function api(
  config: Config,
  route: string,
  options: ApiOptions = {},
  auth = true,
): Promise<any> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.body !== undefined && !headers["content-type"]) headers["content-type"] = "application/json";
  if (auth) {
    const apiKey = await getApiKey();
    if (!apiKey) throw new Error("Not logged in. Run `infrencex login --with-api-key`.");
    headers.authorization = `Bearer ${apiKey}`;
  }
  const response = await fetch(`${String(config.gateway).replace(/\/$/, "")}${route}`, {
    ...options,
    headers,
    signal: options.signal ?? AbortSignal.timeout(180_000),
  });
  const text = await response.text();
  let body: any;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { error: { message: text || `HTTP ${response.status}` } };
  }
  if (!response.ok) {
    const error: ApiError = new Error(body.error?.message ?? `HTTP ${response.status}`);
    error.status = response.status;
    error.code = body.error?.code;
    throw error;
  }
  return body;
}
