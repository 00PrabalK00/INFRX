import type { ToolModule } from "../types/index.js";
import { click, diffScreenshots, isEnabled as guiEnabled, openApp, screenshot, type } from "../services/computerUse.js";
import { pushToTalk, recordOnce, transcribe, isEnabled as voiceEnabled } from "../services/voiceInput.js";
import { readClipboard, storeFromPath } from "../services/imagePaste.js";

// GUI tools ----------------------------------------------------------

export const guiStatusTool: ToolModule = {
  name: "gui_status",
  description: "Report whether computer-use (click/type/screenshot) is enabled (INFRENCEX_GUI=1).",
  schema: { type: "object", properties: {} },
  async run() {
    return JSON.stringify({ enabled: guiEnabled(), platform: process.platform });
  },
};

export const guiScreenshotTool: ToolModule = {
  name: "gui_screenshot",
  description: "Capture the desktop to a PNG. Requires INFRENCEX_GUI=1.",
  schema: { type: "object", properties: { path: { type: "string" } } },
  async run(input) {
    const result = await screenshot(input.path ? String(input.path) : undefined);
    return JSON.stringify(result);
  },
};

export const guiClickTool: ToolModule = {
  name: "gui_click",
  description: "Move the pointer to (x,y) and click. Requires INFRENCEX_GUI=1 and a platform helper (cliclick / xdotool / PowerShell).",
  schema: {
    type: "object",
    required: ["x", "y"],
    properties: {
      x: { type: "integer" },
      y: { type: "integer" },
      button: { type: "string", enum: ["left", "right", "middle"] },
      double: { type: "boolean" },
    },
  },
  async run(input) {
    const result = await click(Number(input.x), Number(input.y), (input.button as any) ?? "left", Boolean(input.double));
    return JSON.stringify(result);
  },
};

export const guiTypeTool: ToolModule = {
  name: "gui_type",
  description: "Type the given text using OS-native send-key. Requires INFRENCEX_GUI=1.",
  schema: { type: "object", required: ["text"], properties: { text: { type: "string" } } },
  async run(input) {
    const result = await type(String(input.text));
    return JSON.stringify(result);
  },
};

export const guiOpenAppTool: ToolModule = {
  name: "gui_open_app",
  description: "Launch a native app or file (open / xdg-open / start). Requires INFRENCEX_GUI=1.",
  schema: { type: "object", required: ["target"], properties: { target: { type: "string" } } },
  async run(input) {
    const result = await openApp(String(input.target));
    return JSON.stringify(result);
  },
};

export const guiDiffTool: ToolModule = {
  name: "gui_screenshot_diff",
  description: "Run ImageMagick `compare` on two screenshots and write a diff PNG. Requires `compare` on PATH.",
  schema: {
    type: "object",
    required: ["baseline", "current"],
    properties: { baseline: { type: "string" }, current: { type: "string" }, out: { type: "string" } },
  },
  async run(input) {
    const result = await diffScreenshots(String(input.baseline), String(input.current), input.out ? String(input.out) : undefined);
    return JSON.stringify(result);
  },
};

// Voice tools --------------------------------------------------------

export const voiceStatusTool: ToolModule = {
  name: "voice_status",
  description: "Report whether voice input is enabled (INFRENCEX_VOICE=1).",
  schema: { type: "object", properties: {} },
  async run() {
    return JSON.stringify({ enabled: voiceEnabled(), platform: process.platform });
  },
};

export const voiceRecordTool: ToolModule = {
  name: "voice_record",
  description: "Record N seconds of audio and transcribe via the gateway STT endpoint. Requires INFRENCEX_VOICE=1.",
  schema: { type: "object", properties: { seconds: { type: "integer" } } },
  async run(input, ctx) {
    const clip = await recordOnce(Number(input.seconds ?? 6));
    const result = await transcribe(ctx.config, clip);
    return JSON.stringify({ text: result.text, provider: result.provider, path: clip.path });
  },
};

export const voicePushToTalkTool: ToolModule = {
  name: "voice_push_to_talk",
  description: "Push-to-talk: record until ~1 s of silence, then transcribe. Requires sox + INFRENCEX_VOICE=1.",
  schema: { type: "object", properties: { max_seconds: { type: "integer" } } },
  async run(input, ctx) {
    const clip = await pushToTalk(Number(input.max_seconds ?? 30));
    const result = await transcribe(ctx.config, clip);
    return JSON.stringify({ text: result.text, provider: result.provider, path: clip.path });
  },
};

// Image paste tools --------------------------------------------------

export const imageClipboardTool: ToolModule = {
  name: "image_from_clipboard",
  description: "Save the current clipboard image as a PNG under ~/.infrencex/images and downscale if oversize. Returns the local path.",
  schema: { type: "object", properties: {} },
  async run() {
    const result = await readClipboard();
    return JSON.stringify(result);
  },
};

export const imageImportTool: ToolModule = {
  name: "image_import",
  description: "Copy an image file the user dropped/typed into the session into ~/.infrencex/images, downscaling if oversize.",
  schema: { type: "object", required: ["source"], properties: { source: { type: "string" } } },
  async run(input) {
    const result = await storeFromPath(String(input.source));
    return JSON.stringify(result);
  },
};
