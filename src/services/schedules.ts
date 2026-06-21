import { mkdir, readFile, readdir, rm, writeFile, appendFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { HOME_DIR } from "../utils/paths.js";

// Scheduled tasks (cron + one-shot).
//
// Each schedule is a JSON file at ~/.infrencex/schedules/<id>.json.
// Two flavors:
//
//   - "once":     fire at a specific ISO timestamp
//   - "cron":     classic 5-field cron expression, evaluated in the
//                 user's local timezone
//
// On every CLI boot, runDueSchedules() walks the directory, fires the
// ones whose next_run is in the past, then advances next_run. Firing a
// schedule means: open a transient session with the saved prompt,
// run the agent non-interactively, append to the schedule's log.
//
// A background daemon mode (`infrencex schedule daemon`) keeps the
// process alive and re-checks every 30s when the user wants always-on
// recurring jobs.

export const SCHEDULE_DIR = path.join(HOME_DIR, "schedules");
export const SCHEDULE_LOG_DIR = path.join(HOME_DIR, "schedules", ".logs");

export interface Schedule {
  id: string;
  created_at: string;
  label: string;
  prompt: string;
  workspace: string;
  model?: string;
  kind: "once" | "cron";
  // once
  run_at?: string;
  // cron
  cron?: string;
  // bookkeeping
  next_run?: string;
  last_run?: string;
  last_status?: "ok" | "fail";
  enabled: boolean;
  notes?: string;
}

async function ensureDirs(): Promise<void> {
  await mkdir(SCHEDULE_DIR, { recursive: true, mode: 0o700 });
  await mkdir(SCHEDULE_LOG_DIR, { recursive: true, mode: 0o700 });
}

function file(id: string): string {
  return path.join(SCHEDULE_DIR, `${id}.json`);
}

export async function listSchedules(): Promise<Schedule[]> {
  await ensureDirs();
  let entries;
  try { entries = await readdir(SCHEDULE_DIR, { withFileTypes: true }); } catch { return []; }
  const out: Schedule[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    if (entry.name.startsWith(".")) continue;
    try {
      const text = await readFile(path.join(SCHEDULE_DIR, entry.name), "utf8");
      out.push(JSON.parse(text) as Schedule);
    } catch {
      // skip corrupt
    }
  }
  out.sort((a, b) => (a.next_run ?? "").localeCompare(b.next_run ?? ""));
  return out;
}

export async function loadSchedule(id: string): Promise<Schedule | null> {
  try {
    return JSON.parse(await readFile(file(id), "utf8")) as Schedule;
  } catch {
    return null;
  }
}

export async function saveSchedule(schedule: Schedule): Promise<void> {
  await ensureDirs();
  await writeFile(file(schedule.id), JSON.stringify(schedule, null, 2) + "\n", { mode: 0o600 });
}

export async function deleteSchedule(id: string): Promise<{ ok: boolean }> {
  try {
    await rm(file(id), { force: true });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

// Minimal 5-field cron evaluator. Fields: minute hour day-of-month
// month day-of-week. Supports *, comma lists, ranges, and step values
// (*/n). Sufficient for the vast majority of "daily review at 8am"
// type schedules.
function parseField(field: string, min: number, max: number): number[] {
  const out = new Set<number>();
  for (const part of field.split(",")) {
    let step = 1;
    let target = part;
    const slash = part.indexOf("/");
    if (slash !== -1) {
      step = Math.max(1, Number(part.slice(slash + 1)) || 1);
      target = part.slice(0, slash);
    }
    let lo = min;
    let hi = max;
    if (target === "*") {
      // keep lo/hi
    } else if (target.includes("-")) {
      const [a, b] = target.split("-");
      lo = Math.max(min, Number(a));
      hi = Math.min(max, Number(b));
    } else {
      const v = Number(target);
      if (Number.isFinite(v)) { lo = v; hi = v; }
    }
    for (let i = lo; i <= hi; i += step) out.add(i);
  }
  return [...out].sort((a, b) => a - b);
}

export function nextCronRun(cron: string, from: Date = new Date()): Date | null {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const minutes = parseField(fields[0]!, 0, 59);
  const hours   = parseField(fields[1]!, 0, 23);
  const doms    = parseField(fields[2]!, 1, 31);
  const months  = parseField(fields[3]!, 1, 12);
  const dows    = parseField(fields[4]!, 0, 6);
  const cursor = new Date(from.getTime() + 60_000);
  cursor.setSeconds(0, 0);
  for (let i = 0; i < 366 * 24 * 60; i++) {
    if (
      minutes.includes(cursor.getMinutes()) &&
      hours.includes(cursor.getHours()) &&
      doms.includes(cursor.getDate()) &&
      months.includes(cursor.getMonth() + 1) &&
      dows.includes(cursor.getDay())
    ) {
      return cursor;
    }
    cursor.setMinutes(cursor.getMinutes() + 1);
  }
  return null;
}

export interface CreateScheduleInput {
  label: string;
  prompt: string;
  workspace: string;
  model?: string;
  kind: "once" | "cron";
  run_at?: string;
  cron?: string;
  notes?: string;
}

export async function createSchedule(input: CreateScheduleInput): Promise<Schedule> {
  const id = randomUUID();
  let next_run: string | undefined;
  if (input.kind === "once") {
    if (!input.run_at) throw new Error("createSchedule: kind=once requires run_at");
    next_run = new Date(input.run_at).toISOString();
  } else {
    if (!input.cron) throw new Error("createSchedule: kind=cron requires cron expression");
    const next = nextCronRun(input.cron);
    if (!next) throw new Error("createSchedule: cron expression did not yield a next run");
    next_run = next.toISOString();
  }
  const schedule: Schedule = {
    id,
    created_at: new Date().toISOString(),
    label: input.label,
    prompt: input.prompt,
    workspace: input.workspace,
    model: input.model,
    kind: input.kind,
    run_at: input.run_at,
    cron: input.cron,
    next_run,
    enabled: true,
    notes: input.notes,
  };
  await saveSchedule(schedule);
  return schedule;
}

export type ScheduleRunner = (schedule: Schedule) => Promise<{ ok: boolean; summary: string }>;

export async function runDueSchedules(runner: ScheduleRunner, opts: { now?: Date } = {}): Promise<Array<{ id: string; status: "ok" | "fail"; summary: string }>> {
  const now = (opts.now ?? new Date()).toISOString();
  const all = await listSchedules();
  const out: Array<{ id: string; status: "ok" | "fail"; summary: string }> = [];
  for (const schedule of all) {
    if (!schedule.enabled) continue;
    if (!schedule.next_run || schedule.next_run > now) continue;
    try {
      const result = await runner(schedule);
      schedule.last_run = new Date().toISOString();
      schedule.last_status = result.ok ? "ok" : "fail";
      out.push({ id: schedule.id, status: schedule.last_status, summary: result.summary });
      await appendFile(
        path.join(SCHEDULE_LOG_DIR, `${schedule.id}.log`),
        `[${schedule.last_run}] ${schedule.last_status}\n${result.summary.slice(0, 2000)}\n\n`,
        { mode: 0o600 },
      );
      if (schedule.kind === "once") {
        schedule.enabled = false;
        schedule.next_run = undefined;
      } else if (schedule.kind === "cron" && schedule.cron) {
        const next = nextCronRun(schedule.cron);
        schedule.next_run = next?.toISOString();
      }
      await saveSchedule(schedule);
    } catch (error: any) {
      schedule.last_status = "fail";
      schedule.last_run = new Date().toISOString();
      await saveSchedule(schedule);
      out.push({ id: schedule.id, status: "fail", summary: error.message });
    }
  }
  return out;
}
