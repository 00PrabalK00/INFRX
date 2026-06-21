import os from "node:os";
import path from "node:path";

export const HOME_DIR = path.join(os.homedir(), ".infrencex");
export const AUTH_FILE = path.join(HOME_DIR, "auth.json");
export const CONFIG_FILE = path.join(HOME_DIR, "config.toml");
export const TRUST_FILE = path.join(HOME_DIR, "trusted.json");
export const SESSION_DIR = path.join(HOME_DIR, "sessions");
export const TASK_DIR = path.join(HOME_DIR, "tasks");
export const AUDIT_FILE = path.join(HOME_DIR, "audit.log");
export const CHECKPOINT_DIR = path.join(HOME_DIR, "checkpoints");

export const MAX_TOOL_OUTPUT = 60_000;
export const MAX_AGENT_TURNS = 40;
export const VERSION = "0.5.0";
