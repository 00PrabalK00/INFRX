import React, { useEffect, useRef, useState } from "react";
import { Box, useApp, useInput } from "ink";
import type { Config, Session } from "../types/index.js";
import { StatusBar } from "./StatusBar.js";
import { History } from "./History.js";
import { Input } from "./Input.js";
import { SelectDialog, type SelectOption } from "./dialogs/SelectDialog.js";
import { type AgentEvent, runAgent } from "../state/agent.js";
import { createSession, listLocalSessions, loadSession, saveSession } from "../services/session.js";
import { allocatedModels, selectUsableModel } from "../services/models.js";
import { findCommand } from "../commands/registry.js";
import { toolNames } from "../tools/registry.js";

interface Props {
  config: Config;
  initialSession: Session;
  initialPrompt?: string;
}

type PickerKind = "model" | "resume" | null;
interface PickerState {
  kind: PickerKind;
  title: string;
  options: SelectOption[];
}

export const App: React.FC<Props> = ({ config, initialSession, initialPrompt }) => {
  const { exit } = useApp();
  const [session, setSession] = useState<Session>(initialSession);
  const [events, setEvents] = useState<AgentEvent[]>([
    { type: "info", text: `InfrenceX CLI ready. /help for commands, /model to pick a model, /resume to switch sessions. Ctrl+C to exit.` },
  ]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<"idle" | "thinking" | "tool" | "error">("idle");
  const [picker, setPicker] = useState<PickerState | null>(null);
  const configRef = useRef(config);
  const sessionRef = useRef(session);

  useEffect(() => {
    configRef.current = config;
  }, [config]);
  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  useEffect(() => {
    (async () => {
      try {
        await selectUsableModel(configRef.current);
        setSession((prev) => ({ ...prev, model: configRef.current.model }));
      } catch (error: any) {
        setEvents((prev) => [...prev, { type: "error", text: `startup: ${error.message}` }]);
      }
      if (initialPrompt) await handleSubmit(initialPrompt);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useInput((input, key) => {
    if (picker) return;
    if (key.ctrl && input === "c") exit();
  });

  function emit(event: AgentEvent) {
    setEvents((prev) => [...prev.slice(-200), event]);
    if (event.type === "tool") setStatus("tool");
    if (event.type === "assistant") setStatus("idle");
    if (event.type === "error") setStatus("error");
  }

  async function openModelPicker() {
    try {
      const allocation = await allocatedModels(configRef.current);
      const options: SelectOption[] = allocation.models
        .filter((entry) => entry.live)
        .map((entry) => ({
          value: entry.id,
          label: `${entry.id === configRef.current.model ? "● " : "  "}${entry.id}`,
          description: `${entry.taskType} · $${entry.outputPrice ?? "?"}/1M out · ${entry.sellers} sellers`,
        }));
      const offline = allocation.models.filter((entry) => !entry.live);
      for (const entry of offline) {
        options.push({ value: entry.id, label: `  ${entry.id} (offline)`, description: entry.taskType });
      }
      if (!options.length) {
        emit({ type: "info", text: "no models allocated to this key" });
        return;
      }
      setPicker({ kind: "model", title: "Pick a model (↑↓ enter, or number)", options });
    } catch (error: any) {
      emit({ type: "error", text: `model picker: ${error.message}` });
    }
  }

  async function openResumePicker() {
    try {
      const sessions = await listLocalSessions(40);
      if (!sessions.length) {
        emit({ type: "info", text: "no saved sessions" });
        return;
      }
      const options: SelectOption[] = sessions.map((item) => ({
        value: item.id,
        label: `${item.id.slice(0, 8)} · ${item.model}`,
        description: `${item.messages} msgs · ${item.workspace.split("/").slice(-2).join("/")} · ${item.updated_at?.slice(0, 19)}`,
      }));
      setPicker({ kind: "resume", title: "Resume a session (↑↓ enter, or number)", options });
    } catch (error: any) {
      emit({ type: "error", text: `resume picker: ${error.message}` });
    }
  }

  async function handlePickerSelect(value: string) {
    const kind = picker?.kind;
    setPicker(null);
    if (kind === "model") {
      configRef.current.model = value;
      setSession((prev) => ({ ...prev, model: value }));
      emit({ type: "info", text: `model set to ${value}` });
    } else if (kind === "resume") {
      try {
        const next = await loadSession(value, configRef.current.workspace);
        sessionRef.current = next;
        setSession(next);
        configRef.current.model = next.model;
        setEvents([{ type: "info", text: `resumed session ${value} (${next.messages.length} messages)` }]);
      } catch (error: any) {
        emit({ type: "error", text: `resume: ${error.message}` });
      }
    }
  }

  async function handleSlash(raw: string): Promise<boolean> {
    const [head, ...restParts] = raw.slice(1).split(/\s+/);
    if (!head) return false;
    if (head === "model" && restParts.length === 0) {
      await openModelPicker();
      return true;
    }
    if (head === "resume") {
      if (restParts.length === 0) {
        await openResumePicker();
        return true;
      }
      try {
        const next = await loadSession(restParts[0]!, configRef.current.workspace);
        sessionRef.current = next;
        setSession(next);
        configRef.current.model = next.model;
        setEvents([{ type: "info", text: `resumed session ${restParts[0]} (${next.messages.length} messages)` }]);
      } catch (error: any) {
        emit({ type: "error", text: `resume: ${error.message}` });
      }
      return true;
    }
    const command = findCommand(head);
    if (!command) {
      emit({ type: "error", text: `unknown command: /${head}` });
      return true;
    }
    if (command.name === "exit") {
      exit();
      return true;
    }
    if (command.name === "clear") {
      const fresh = await createSession(configRef.current, toolNames());
      await saveSession(fresh);
      setSession(fresh);
      setEvents([{ type: "info", text: "started a new session" }]);
      return true;
    }
    const captureLogs: string[] = [];
    const originalLog = console.log;
    const originalError = console.error;
    console.log = (...args: unknown[]) => captureLogs.push(args.join(" "));
    console.error = (...args: unknown[]) => captureLogs.push(args.join(" "));
    try {
      await command.run({
        config: configRef.current,
        positional: [command.name, ...restParts],
        options: {},
        session: sessionRef.current,
        interactive: true,
      });
      if (command.name === "memory" && restParts[0] === "clear") {
        await allocatedModels(configRef.current).catch(() => undefined);
      }
    } catch (error: any) {
      captureLogs.push(`error: ${error.message}`);
    } finally {
      console.log = originalLog;
      console.error = originalError;
    }
    for (const line of captureLogs) emit({ type: "info", text: line });
    return true;
  }

  async function handleSubmit(value: string) {
    if (busy) return;
    if (value.startsWith("/")) {
      await handleSlash(value);
      return;
    }
    setBusy(true);
    setStatus("thinking");
    try {
      await runAgent(sessionRef.current, value, configRef.current, {
        emit,
        interactive: true,
      });
      setSession({ ...sessionRef.current });
    } catch (error: any) {
      emit({ type: "error", text: error.message });
    } finally {
      setBusy(false);
      setStatus("idle");
    }
  }

  return (
    <Box flexDirection="column">
      <StatusBar config={configRef.current} session={session} status={status} />
      <History events={events} />
      {picker ? (
        <SelectDialog
          title={picker.title}
          options={picker.options}
          onSelect={handlePickerSelect}
          onCancel={() => setPicker(null)}
        />
      ) : (
        <Input disabled={busy} onSubmit={handleSubmit} />
      )}
    </Box>
  );
};
