import React, { useEffect, useRef, useState } from "react";
import { Box, useApp, useInput } from "ink";
import type { Config, Session } from "../types/index.js";
import { StatusBar } from "./StatusBar.js";
import { History } from "./History.js";
import { Input } from "./Input.js";
import { Welcome } from "./Welcome.js";
import { SponsoredLine, adsEligibleInCurrentEnv } from "./SponsoredLine.js";
import {
  getAdCredits,
  getAdPreferences,
  openAd,
  selectAd,
  verifyAd,
  type AdPreferences,
  type SponsoredMessage,
} from "../services/adClient.js";
import { randomUUID } from "node:crypto";
import { VERSION } from "../utils/paths.js";
import { SelectDialog, type SelectOption } from "./dialogs/SelectDialog.js";
import { type AgentEvent, runAgent } from "../state/agent.js";
import { expandRefs } from "../utils/refs.js";
import { toolNames } from "../tools/registry.js";
import { createSession, listLocalSessions, loadSession, saveSession } from "../services/session.js";
import { allocatedModels, selectUsableModel } from "../services/models.js";
import { findCommand } from "../commands/registry.js";
import { compactMessagesForHandoff } from "../services/memory.js";
import { persistUserConfig } from "../services/config.js";

const PERMISSION_PRESETS: Array<{ value: string; label: string; description: string; sandbox: Config["sandbox_mode"]; approval: Config["approval_policy"] }> = [
  { value: "view-only", label: "View only", description: "Read & search files. No writes. No shell.", sandbox: "read-only", approval: "on-request" },
  { value: "edit-with-approvals", label: "Edit with approvals", description: "Writes & commands but each one requires y/N.", sandbox: "workspace-write", approval: "untrusted" },
  { value: "make-all-edits", label: "Make all edits", description: "Writes auto-approved. Risky commands still prompt.", sandbox: "workspace-write", approval: "on-request" },
  { value: "fully-autonomous", label: "Fully autonomous", description: "No prompts. No sandbox. Full shell access. Use with care.", sandbox: "danger-full-access", approval: "never" },
];

interface Props {
  config: Config;
  initialSession: Session;
  initialPrompt?: string;
}

type PickerKind = "model" | "resume" | "permissions" | null;
interface PickerState {
  kind: PickerKind;
  title: string;
  options: SelectOption[];
}

export const App: React.FC<Props> = ({ config, initialSession, initialPrompt }) => {
  const { exit } = useApp();
  const [session, setSession] = useState<Session>(initialSession);
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<"idle" | "thinking" | "tool" | "error">("idle");
  const [picker, setPicker] = useState<PickerState | null>(null);
  const [ad, setAd] = useState<SponsoredMessage | null>(null);
  const [adEarned, setAdEarned] = useState<number>(0);
  const [adPrefs, setAdPrefs] = useState<AdPreferences | null>(null);
  const [adAvailableUsd, setAdAvailableUsd] = useState<number | null>(null);
  const configRef = useRef(config);
  const sessionRef = useRef(session);
  const activeAdRef = useRef<SponsoredMessage | null>(null);
  const adShownAtRef = useRef<number>(0);
  const adPrefsRef = useRef<AdPreferences | null>(null);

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

  // Best-effort ad preferences + credit balance fetch. Drives both UI
  // hints (Welcome card, StatusBar) and gates whether we even bother
  // calling /api/my/ads/select per turn.
  useEffect(() => {
    if (!adsEligibleInCurrentEnv()) return;
    (async () => {
      try {
        const [prefs, credits] = await Promise.all([
          getAdPreferences(configRef.current).catch(() => null),
          getAdCredits(configRef.current).catch(() => null),
        ]);
        if (prefs) {
          adPrefsRef.current = prefs;
          setAdPrefs(prefs);
        }
        if (credits) setAdAvailableUsd(credits.availableUsd);
      } catch {
        /* ignore */
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Best-effort update check. Never blocks, never enforces — just a one-line
  // banner that prints once at boot if the gateway advertises a newer CLI.
  useEffect(() => {
    (async () => {
      try {
        const gateway = String(configRef.current.gateway).replace(/\/$/, "");
        const res = await fetch(`${gateway}/api/cli/version`, {
          signal: AbortSignal.timeout(2_000),
        });
        if (!res.ok) return;
        const body = (await res.json()) as { data?: { version?: string; downloadUrl?: string } };
        const latest = body.data?.version;
        const url = body.data?.downloadUrl;
        if (latest && latest !== VERSION) {
          emit({
            type: "info",
            text: `update: infrencex CLI ${latest} available (you have ${VERSION}). curl -fsSL ${url ?? "https://infrencex.com/downloads/infrencex-cli.mjs"} -o ~/.local/bin/infrencex`,
          });
        }
      } catch {
        /* offline / blocked / older gateway — ignore */
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useInput((input, key) => {
    if (picker) return;
    if (key.ctrl && input === "c") exit();
    if (input === "o" && activeAdRef.current) {
      const adToOpen = activeAdRef.current;
      void openAd(configRef.current, adToOpen);
      emit({ type: "info", text: `opened ${adToOpen.destinationUrl}` });
    }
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
      persistUserConfig({ model: value }).catch((error) =>
        emit({ type: "error", text: `persist model: ${error.message}` }),
      );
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
    } else if (kind === "permissions") {
      const preset = PERMISSION_PRESETS.find((option) => option.value === value);
      if (preset) {
        configRef.current.sandbox_mode = preset.sandbox;
        configRef.current.approval_policy = preset.approval;
        setSession((prev) => ({ ...prev }));
        emit({ type: "info", text: `permissions: ${preset.label} (sandbox=${preset.sandbox}, approval=${preset.approval}) — saved to ~/.infrencex/config.toml` });
        persistUserConfig({ sandbox_mode: preset.sandbox, approval_policy: preset.approval }).catch((error) =>
          emit({ type: "error", text: `persist permissions: ${error.message}` }),
        );
      }
    }
  }

  function openPermissionsPicker() {
    const options: SelectOption[] = PERMISSION_PRESETS.map((preset) => {
      const current = preset.sandbox === configRef.current.sandbox_mode && preset.approval === configRef.current.approval_policy;
      return {
        value: preset.value,
        label: `${current ? "● " : "  "}${preset.label}`,
        description: preset.description,
      };
    });
    setPicker({ kind: "permissions", title: "Edit permissions (↑↓ enter, or number)", options });
  }

  function runCompact() {
    const session = sessionRef.current;
    if (session.messages.length <= 2) {
      emit({ type: "info", text: "nothing to compact yet" });
      return;
    }
    const before = session.messages.length;
    const systemMessages = session.messages.filter((message) => message.role === "system");
    const summary = compactMessagesForHandoff(session.messages);
    const compacted = {
      ...session,
      messages: [
        ...systemMessages,
        {
          role: "system" as const,
          content: `[compacted ${before} earlier messages]\n${summary}`,
        },
      ],
    };
    sessionRef.current = compacted;
    setSession(compacted);
    saveSession(compacted).catch(() => undefined);
    emit({ type: "info", text: `compacted ${before} messages into a summary` });
  }

  async function handleSlash(raw: string): Promise<boolean> {
    const [head, ...restParts] = raw.slice(1).split(/\s+/);
    if (!head) return false;
    if (head === "model" && restParts.length === 0) {
      await openModelPicker();
      return true;
    }
    if (head === "permissions") {
      openPermissionsPicker();
      return true;
    }
    if (head === "compact") {
      runCompact();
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
      if (command.name === "ads") {
        const [prefs, credits] = await Promise.all([
          getAdPreferences(configRef.current).catch(() => null),
          getAdCredits(configRef.current).catch(() => null),
        ]);
        if (prefs) {
          adPrefsRef.current = prefs;
          setAdPrefs(prefs);
        }
        if (credits) setAdAvailableUsd(credits.availableUsd);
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
    setAdEarned(0);
    setAd(null);
    activeAdRef.current = null;

    // Kick off ad selection in parallel with the agent run. The selection
    // service is bounded to 100 ms server-side; even if it stalls beyond
    // that, the inference is already underway. Skip entirely when the
    // user has disabled sponsored inference server-side — saves a round
    // trip per turn and respects the preference even before the server
    // would have refused the request.
    const adRequestId = randomUUID();
    const adsAllowed = adsEligibleInCurrentEnv() && adPrefsRef.current?.enabled !== false;
    if (adsAllowed) {
      void selectAd(configRef.current, adRequestId, VERSION).then((picked) => {
        if (!picked) return;
        activeAdRef.current = picked;
        adShownAtRef.current = Date.now();
        setAd(picked);
      });
    }

    try {
      // Expand @file references (opencode-style). File contents get
      // inlined at the end of the prompt; non-existent paths surface
      // as [unreadable] markers so the model knows.
      const expanded = await expandRefs(value, configRef.current);
      for (const ref of expanded.refs) {
        if (ref.ok) {
          emit({ type: "info", text: `attached @${ref.ref} (${ref.bytes ?? 0} bytes${ref.truncated ? ", truncated" : ""})` });
        } else {
          emit({ type: "error", text: `@${ref.ref}: ${ref.reason}` });
        }
      }
      await runAgent(sessionRef.current, expanded.prompt, configRef.current, {
        emit,
        interactive: true,
      });
      setSession({ ...sessionRef.current });
    } catch (error: any) {
      emit({ type: "error", text: error.message });
    } finally {
      setBusy(false);
      setStatus("idle");
      // Verify the impression once it's been on screen long enough. The
      // server enforces the same minimum visibility, so any race here just
      // rejects rather than over-crediting.
      const currentAd = activeAdRef.current as SponsoredMessage | null;
      if (currentAd) {
        const visibleMs = Date.now() - adShownAtRef.current;
        const waitMore = Math.max(0, currentAd.minimumVisibleMs - visibleMs);
        setTimeout(async () => {
          const result = await verifyAd(
            configRef.current,
            currentAd,
            Date.now() - adShownAtRef.current,
          );
          if (result && result.creditedUsd > 0) {
            setAdEarned(result.creditedUsd);
            emit({
              type: "info",
              text: `You earned $${result.creditedUsd.toFixed(3)} in sponsored inference credit.`,
            });
            getAdCredits(configRef.current)
              .then((credits) => setAdAvailableUsd(credits.availableUsd))
              .catch(() => undefined);
          }
          // Keep the ad on screen until the verify call returns so users see
          // both the line and the earned message together.
          setTimeout(() => {
            setAd(null);
            activeAdRef.current = null;
          }, 1500);
        }, waitMore);
      }
    }
  }

  const hasConversation = events.some((event) => event.type === "user" || event.type === "assistant");

  return (
    <Box flexDirection="column">
      <StatusBar
        config={configRef.current}
        session={session}
        status={status}
        adsEnabled={adPrefs?.enabled ?? null}
        adAvailableUsd={adAvailableUsd}
      />
      {hasConversation ? null : (
        <Welcome config={configRef.current} adPrefs={adPrefs} adAvailableUsd={adAvailableUsd} />
      )}
      <History events={events} />
      <SponsoredLine ad={ad} earnedUsd={adEarned} />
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
