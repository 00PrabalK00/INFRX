import { MAX_TOOL_OUTPUT } from "./paths.js";

export function trimOutput(value: unknown, limit = MAX_TOOL_OUTPUT): string {
  const text = String(value ?? "");
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n[output truncated at ${limit} characters]`;
}

export function parseScalar(raw: string): string | number | boolean {
  const value = raw.trim();
  if (value.startsWith('"') && value.endsWith('"')) return JSON.parse(value);
  if (value === "true") return true;
  if (value === "false") return false;
  const number = Number(value);
  return Number.isFinite(number) ? number : value;
}

export function parseToml(text: string): Record<string, string | number | boolean> {
  const result: Record<string, string | number | boolean> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+#.*$/, "").trim();
    if (!line || line.startsWith("[") || !line.includes("=")) continue;
    const [key, ...rest] = line.split("=");
    result[key.trim()] = parseScalar(rest.join("="));
  }
  return result;
}
