import React, { useEffect, useState } from "react";
import { Box, Text, useApp, useInput } from "ink";
import TextInput from "ink-text-input";
import { writeFile } from "node:fs/promises";
import { CONFIG_FILE } from "../utils/paths.js";
import { ensureHome } from "../services/storage.js";
import { saveApiKey } from "../services/auth.js";
import { getTheme } from "../outputStyles/themes.js";

// 3-option setup wizard.
//
//   1. Login from InfrenceX  → confirm gateway, paste ix_live_ key
//   2. BYOK from a provider  → pick provider, paste provider key
//   3. Custom setup           → free-form gateway + key + model
//
// All three land in ~/.infrencex/auth.json + ~/.infrencex/config.toml.
// BYOK stores the provider name so the gateway / failover layer can
// route requests through the user's own account instead of our pool.

type Mode = "infrencex" | "byok" | "custom";

type Step =
  | "intro"
  | "modePicker"
  | "infrencex.gateway"
  | "infrencex.key"
  | "infrencex.model"
  | "byok.provider"
  | "byok.key"
  | "byok.model"
  | "custom.gateway"
  | "custom.key"
  | "custom.model"
  | "saving"
  | "done";

interface Provider {
  id: string;
  label: string;
  defaultModel: string;
  keyHint: string;
  description: string;
  gateway: string;
}

const PROVIDERS: Provider[] = [
  { id: "anthropic",  label: "Anthropic",   defaultModel: "claude-sonnet-4-6", keyHint: "sk-ant-...",    description: "Claude Opus, Sonnet, Haiku.",          gateway: "https://api.anthropic.com" },
  { id: "openai",     label: "OpenAI",      defaultModel: "gpt-4.1",            keyHint: "sk-...",        description: "GPT-4.1, GPT-5 family.",                gateway: "https://api.openai.com/v1" },
  { id: "groq",       label: "Groq",        defaultModel: "llama-3.3-70b",      keyHint: "gsk_...",       description: "Fastest open-weight inference.",        gateway: "https://api.groq.com/openai/v1" },
  { id: "together",   label: "Together AI", defaultModel: "Qwen/Qwen2.5-72B",   keyHint: "...",           description: "Open weights, low cost.",               gateway: "https://api.together.xyz/v1" },
  { id: "openrouter", label: "OpenRouter",  defaultModel: "openrouter/auto",    keyHint: "sk-or-...",     description: "Routes across many providers.",         gateway: "https://openrouter.ai/api/v1" },
];

interface Props {
  onFinished: () => void;
}

interface ConfigBlob {
  gateway: string;
  key: string;
  model: string;
  provider?: string;
  mode: Mode;
}

export const InitWizard: React.FC<Props> = ({ onFinished }) => {
  const theme = getTheme();
  const { exit } = useApp();
  const [step, setStep] = useState<Step>("intro");
  const [mode, setMode] = useState<Mode>("infrencex");
  const [modeCursor, setModeCursor] = useState(0);
  const [providerCursor, setProviderCursor] = useState(0);
  const [gateway, setGateway] = useState("https://infrencex.com");
  const [key, setKey] = useState("");
  const [model, setModel] = useState("kimi-k2.6:cloud");
  const [provider, setProvider] = useState<Provider | null>(null);
  const [error, setError] = useState<string>("");

  const blob: ConfigBlob = { gateway, key, model, provider: provider?.id, mode };

  useEffect(() => {
    if (step !== "saving") return;
    (async () => {
      try {
        if (mode === "infrencex" && !key.startsWith("ix_live_")) {
          throw new Error("InfrenceX keys start with ix_live_.");
        }
        if (mode !== "infrencex" && key.length < 8) {
          throw new Error("Key looks too short — paste the full provider key.");
        }
        await ensureHome();
        await saveApiKey(key, gateway);
        const lines = [
          `gateway = "${gateway}"`,
          `model = "${model}"`,
          `max_price_per_million = 5`,
          `max_tokens = 4096`,
          `sandbox_mode = "workspace-write"`,
          `approval_policy = "on-request"`,
          `tool_protocol = "text"`,
          `auth_mode = "${mode}"`,
        ];
        if (provider) lines.push(`byok_provider = "${provider.id}"`);
        await writeFile(CONFIG_FILE, lines.join("\n") + "\n", { mode: 0o600 });
        setStep("done");
      } catch (err: any) {
        setError(err.message);
        setStep(mode === "infrencex" ? "infrencex.key" : mode === "byok" ? "byok.key" : "custom.key");
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  useEffect(() => {
    if (step === "done") {
      const id = setTimeout(() => {
        onFinished();
        exit();
      }, 1500);
      return () => clearTimeout(id);
    }
    return undefined;
  }, [step, onFinished, exit]);

  useInput((_input, keyPress) => {
    if (step === "modePicker") {
      if (keyPress.upArrow) setModeCursor((c) => Math.max(0, c - 1));
      if (keyPress.downArrow) setModeCursor((c) => Math.min(2, c + 1));
      if (keyPress.return) {
        const choice: Mode = modeCursor === 0 ? "infrencex" : modeCursor === 1 ? "byok" : "custom";
        setMode(choice);
        if (choice === "infrencex") {
          setGateway("https://infrencex.com");
          setModel("kimi-k2.6:cloud");
          setStep("infrencex.gateway");
        } else if (choice === "byok") {
          setStep("byok.provider");
        } else {
          setGateway("");
          setModel("");
          setStep("custom.gateway");
        }
      }
    } else if (step === "byok.provider") {
      if (keyPress.upArrow) setProviderCursor((c) => Math.max(0, c - 1));
      if (keyPress.downArrow) setProviderCursor((c) => Math.min(PROVIDERS.length - 1, c + 1));
      if (keyPress.return) {
        const chosen = PROVIDERS[providerCursor]!;
        setProvider(chosen);
        setGateway(chosen.gateway);
        setModel(chosen.defaultModel);
        setStep("byok.key");
      }
    }
  });

  const header = (sub: string) => (
    <Box borderStyle="round" borderColor={theme.accent} paddingX={1} marginBottom={1} flexDirection="column">
      <Text color={theme.accent} bold>InfrenceX CLI — setup</Text>
      <Text dimColor>{sub}</Text>
    </Box>
  );

  return (
    <Box flexDirection="column" paddingX={1}>
      {step === "intro" && (
        <>
          {header("Press enter to begin.")}
          <Box>
            <Text color={theme.accent}>{">"}</Text>
            <Text> </Text>
            <TextInput
              value=""
              onChange={() => undefined}
              onSubmit={() => setStep("modePicker")}
              placeholder="press enter to continue"
            />
          </Box>
        </>
      )}

      {step === "modePicker" && (
        <>
          {header("Choose how you want to authenticate.")}
          <Box flexDirection="column">
            {[
              { id: "infrencex", label: "Login from InfrenceX",        hint: "Use your ix_live_ key. Pay per use. Includes failover + ads credit." },
              { id: "byok",      label: "BYOK from a provider",        hint: "Paste a key from Anthropic / OpenAI / Groq / Together / OpenRouter." },
              { id: "custom",    label: "Custom setup",                 hint: "Free-form gateway URL, key, and model id. For gateways you host." },
            ].map((option, index) => {
              const active = index === modeCursor;
              return (
                <Box key={option.id} flexDirection="column" marginBottom={index === 2 ? 0 : 1}>
                  <Box>
                    <Text color={active ? theme.accent : undefined} bold={active}>
                      {active ? "› " : "  "}
                      {index + 1}. {option.label}
                    </Text>
                  </Box>
                  <Box paddingLeft={5}>
                    <Text dimColor>{option.hint}</Text>
                  </Box>
                </Box>
              );
            })}
            <Box marginTop={1}>
              <Text dimColor>↑/↓ select  ·  enter confirm</Text>
            </Box>
          </Box>
        </>
      )}

      {step === "infrencex.gateway" && (
        <>
          {header("InfrenceX login · step 1/3 — confirm gateway URL.")}
          <Box>
            <Text color={theme.accent}>{">"}</Text>
            <Text> </Text>
            <TextInput value={gateway} onChange={setGateway} onSubmit={() => setStep("infrencex.key")} />
          </Box>
        </>
      )}
      {step === "infrencex.key" && (
        <>
          {header("InfrenceX login · step 2/3 — paste your ix_live_ API key.")}
          {error ? <Text color={theme.error}>{error}</Text> : null}
          <Box>
            <Text color={theme.accent}>{">"}</Text>
            <Text> </Text>
            <TextInput value={key} onChange={setKey} onSubmit={() => setStep("infrencex.model")} mask="*" placeholder="ix_live_..." />
          </Box>
        </>
      )}
      {step === "infrencex.model" && (
        <>
          {header("InfrenceX login · step 3/3 — pick a default model id.")}
          <Box>
            <Text color={theme.accent}>{">"}</Text>
            <Text> </Text>
            <TextInput value={model} onChange={setModel} onSubmit={() => setStep("saving")} />
          </Box>
        </>
      )}

      {step === "byok.provider" && (
        <>
          {header("BYOK · step 1/3 — pick your provider.")}
          <Box flexDirection="column">
            {PROVIDERS.map((entry, index) => {
              const active = index === providerCursor;
              return (
                <Box key={entry.id}>
                  <Text color={active ? theme.accent : undefined} bold={active}>
                    {active ? "› " : "  "}
                    {entry.label.padEnd(14)}
                  </Text>
                  <Text dimColor>{entry.description}  ({entry.keyHint})</Text>
                </Box>
              );
            })}
            <Box marginTop={1}>
              <Text dimColor>↑/↓ select  ·  enter confirm</Text>
            </Box>
          </Box>
        </>
      )}
      {step === "byok.key" && (
        <>
          {header(`BYOK · step 2/3 — paste your ${provider?.label ?? "provider"} key.`)}
          {error ? <Text color={theme.error}>{error}</Text> : null}
          <Box>
            <Text color={theme.accent}>{">"}</Text>
            <Text> </Text>
            <TextInput value={key} onChange={setKey} onSubmit={() => setStep("byok.model")} mask="*" placeholder={provider?.keyHint ?? "key..."} />
          </Box>
        </>
      )}
      {step === "byok.model" && (
        <>
          {header(`BYOK · step 3/3 — confirm model (default ${provider?.defaultModel ?? ""}).`)}
          <Box>
            <Text color={theme.accent}>{">"}</Text>
            <Text> </Text>
            <TextInput value={model} onChange={setModel} onSubmit={() => setStep("saving")} />
          </Box>
        </>
      )}

      {step === "custom.gateway" && (
        <>
          {header("Custom · step 1/3 — gateway URL (e.g. https://gateway.example.com).")}
          <Box>
            <Text color={theme.accent}>{">"}</Text>
            <Text> </Text>
            <TextInput value={gateway} onChange={setGateway} onSubmit={() => setStep("custom.key")} placeholder="https://..." />
          </Box>
        </>
      )}
      {step === "custom.key" && (
        <>
          {header("Custom · step 2/3 — API key (any format your gateway accepts).")}
          {error ? <Text color={theme.error}>{error}</Text> : null}
          <Box>
            <Text color={theme.accent}>{">"}</Text>
            <Text> </Text>
            <TextInput value={key} onChange={setKey} onSubmit={() => setStep("custom.model")} mask="*" />
          </Box>
        </>
      )}
      {step === "custom.model" && (
        <>
          {header("Custom · step 3/3 — default model id.")}
          <Box>
            <Text color={theme.accent}>{">"}</Text>
            <Text> </Text>
            <TextInput value={model} onChange={setModel} onSubmit={() => setStep("saving")} placeholder="model id" />
          </Box>
        </>
      )}

      {step === "saving" && (
        <>
          {header("Writing ~/.infrencex/auth.json + config.toml...")}
          <Text dimColor>saving...</Text>
        </>
      )}
      {step === "done" && (
        <>
          {header(`Setup complete (${blob.mode}${blob.provider ? ` · ${blob.provider}` : ""}).`)}
          <Text color="green">Launching the CLI...</Text>
        </>
      )}
    </Box>
  );
};
