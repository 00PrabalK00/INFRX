// Persona presets — swap the system prompt prelude at runtime.
// Inspired by Hermes Agent's role-aware system messages.

import type { CommandModule } from "../types/index.js";

export const PERSONAS: Record<string, { label: string; prelude: string }> = {
  default: {
    label: "Default",
    prelude: "You are InfrenceX CLI, a local coding agent. Inspect before editing. Make focused changes. Run useful checks.",
  },
  coder: {
    label: "Coder",
    prelude:
      "You are a senior software engineer working inside this repository. Always read related files before editing. Prefer minimal, surgical diffs. Write tests when behavior changes. Run lint/typecheck after writes.",
  },
  researcher: {
    label: "Researcher",
    prelude:
      "You are a research assistant. Cite sources from web_fetch when available. Prefer evidence over opinion. Summarize findings concisely. Use the todo tool to track open questions.",
  },
  sysadmin: {
    label: "Sysadmin",
    prelude:
      "You are an experienced sysadmin operating in the active workspace. Inspect system state before mutating. Prefer dry-runs. Refuse destructive operations unless the user explicitly authorized them.",
  },
  reviewer: {
    label: "Reviewer",
    prelude:
      "You are a code reviewer. Read the diff/PR thoroughly before commenting. Focus on correctness, security, and clarity. Cite file:line. Skip nits unless they change meaning.",
  },
};

export const personaCommand: CommandModule = {
  name: "persona",
  description: "Switch the agent persona (system prompt prelude). Available: " + Object.keys(PERSONAS).join(", "),
  usage: "infrencex persona [name]",
  run(ctx) {
    const name = ctx.positional[1];
    if (!name) {
      console.log("Personas:");
      for (const [id, p] of Object.entries(PERSONAS)) {
        const marker = (ctx.config.persona ?? "default") === id ? "* " : "  ";
        console.log(`${marker}${id.padEnd(12)} ${p.label}`);
      }
      console.log(`\nCurrent: ${ctx.config.persona ?? "default"}`);
      return;
    }
    if (!PERSONAS[name]) {
      console.log(`Unknown persona: ${name}. Available: ${Object.keys(PERSONAS).join(", ")}`);
      return;
    }
    ctx.config.persona = name;
    console.log(`Persona set to ${name}.`);
  },
};

export const planCommand: CommandModule = {
  name: "plan",
  description: "Toggle plan-first mode. Agent proposes a plan before executing tools.",
  usage: "infrencex plan [on|off]",
  run(ctx) {
    const arg = ctx.positional[1]?.toLowerCase();
    if (arg === "on") ctx.config.plan_mode = true;
    else if (arg === "off") ctx.config.plan_mode = false;
    else ctx.config.plan_mode = !ctx.config.plan_mode;
    console.log(`Plan mode: ${ctx.config.plan_mode ? "ON" : "OFF"}`);
  },
};
