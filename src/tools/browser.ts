import type { ToolModule } from "../types/index.js";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";

// Browser automation tool. Wraps Playwright (Chromium) for headless
// browser checks — essential for verifying frontend changes per the
// goal's "browser checks for frontend" pillar. Playwright is opt-in:
// the tool degrades to a clear "playwright not available" message when
// it isn't installed in the active project (npx will report failure)
// so non-frontend projects keep working unchanged.

function runNode(script: string, cwd: string, timeoutMs = 90_000): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise(async (resolve) => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "infrencex-browser-"));
    const file = path.join(tmp, "script.mjs");
    await writeFile(file, script, "utf8");
    const child = spawn("node", [file], { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (chunk) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk) => (stderr += chunk.toString()));
    child.on("close", async (code) => {
      clearTimeout(timer);
      await rm(tmp, { recursive: true, force: true });
      resolve({ stdout, stderr, code: typeof code === "number" ? code : -1 });
    });
    child.on("error", async (error) => {
      clearTimeout(timer);
      await rm(tmp, { recursive: true, force: true });
      resolve({ stdout, stderr: String(error.message), code: -1 });
    });
  });
}

export const browserCheckTool: ToolModule = {
  name: "browser_check",
  description:
    "Open a URL in a headless Chromium (via Playwright), report the document title, any console errors, the final URL after redirects, and a screenshot path. Use after frontend edits to verify the page renders without runtime errors.",
  schema: {
    type: "object",
    required: ["url"],
    properties: {
      url: { type: "string", description: "URL or path to load. Relative paths are resolved as file:// against the workspace." },
      wait_ms: { type: "integer", description: "Extra wait after load, in ms. Default 800." },
      width: { type: "integer", description: "Viewport width. Default 1280." },
      height: { type: "integer", description: "Viewport height. Default 800." },
      screenshot_path: { type: "string", description: "Output screenshot path (workspace-relative). Defaults to .infrencex/browser-check.png." },
    },
  },
  async run(input, ctx) {
    const url = String(input.url);
    const wait = Math.max(0, Math.min(30_000, Number(input.wait_ms ?? 800)));
    const width = Math.max(200, Math.min(3840, Number(input.width ?? 1280)));
    const height = Math.max(200, Math.min(2160, Number(input.height ?? 800)));
    const shotRel = String(input.screenshot_path ?? ".infrencex/browser-check.png");
    const shotAbs = path.isAbsolute(shotRel) ? shotRel : path.join(ctx.config.workspace, shotRel);
    const script = `
import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const url = ${JSON.stringify(url)};
const shot = ${JSON.stringify(shotAbs)};
const waitMs = ${wait};
const width = ${width};
const height = ${height};

const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width, height } });
const page = await ctx.newPage();
const consoleErrors = [];
page.on("console", (msg) => {
  if (msg.type() === "error") consoleErrors.push(msg.text());
});
const pageErrors = [];
page.on("pageerror", (err) => pageErrors.push(String(err && err.message ? err.message : err)));
let nav = null;
try {
  nav = await page.goto(url, { waitUntil: "load", timeout: 30_000 });
  await page.waitForTimeout(waitMs);
} catch (error) {
  console.error(JSON.stringify({ ok: false, error: error.message }));
  await browser.close();
  process.exit(1);
}
await mkdir(path.dirname(shot), { recursive: true });
await page.screenshot({ path: shot, fullPage: false });
const title = await page.title();
const finalUrl = page.url();
const status = nav?.status() ?? null;
await browser.close();
console.log(JSON.stringify({
  ok: true,
  title,
  status,
  final_url: finalUrl,
  screenshot: shot,
  console_errors: consoleErrors.slice(0, 20),
  page_errors: pageErrors.slice(0, 20),
}, null, 2));
`;
    const result = await runNode(script, ctx.config.workspace, 120_000);
    if (result.code !== 0) {
      const hint = /Cannot find module 'playwright'|MODULE_NOT_FOUND/.test(result.stderr)
        ? "\n\nHint: Playwright is not installed in this workspace. Run `npm install --save-dev playwright && npx playwright install chromium` first."
        : "";
      return `browser_check failed (exit ${result.code}).${hint}\nstderr:\n${result.stderr.slice(0, 4000)}`;
    }
    return result.stdout.trim();
  },
};
