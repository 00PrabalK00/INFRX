import React, { useEffect, useRef, useState } from "react";
import { Box, useApp, useInput } from "ink";
import type { Config, Session } from "../types/index.js";
import { StatusBar } from "./StatusBar.js";
import { History } from "./History.js";
import { Input } from "./Input.js";
import { type AgentEvent, runAgent } from "../state/agent.js";
import { createSession, saveSession } from "../services/session.js";
import { allocatedModels, selectUsableModel } from "../services/models.js";
import { findCommand } from "../commands/registry.js";
import { toolNames } from "../tools/registry.js";

interface Props {
  config: Config;
  initialSession: Session;
  initialPrompt?: string;
}

export const App: React.FC<Props> = ({ config, initialSession, initialPrompt }) => {
  const { exit } = useApp();
  const [session, setSession] = useState<Session>(initialSession);
  const [events, setEvents] = useState<AgentEvent[]>([
    { type: "info", text: `InfrenceX CLI ready. Type /help for commands. Ctrl+C to exit.` },
  ]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<"idle" | "thinking" | "tool" | "error">("idle");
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
    if (key.ctrl && input === "c") exit();
  });

  function emit(event: AgentEvent) {
    setEvents((prev) => [...prev.slice(-200), event]);
    if (event.type === "tool") setStatus("tool");
    if (event.type === "assistant") setStatus("idle");
    if (event.type === "error") setStatus("error");
  }

  async function handleSlash(raw: string): Promise<boolean> {
    const [head, ...restParts] = raw.slice(1).split(/\s+/);
    if (!head) return false;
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
        // refresh allocation so memory cleared show is reflected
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
      <Input disabled={busy} onSubmit={handleSubmit} />
    </Box>
  );
};
