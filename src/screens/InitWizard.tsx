import React, { useEffect, useState } from "react";
import { Box, Text, useApp } from "ink";
import TextInput from "ink-text-input";
import { writeFile } from "node:fs/promises";
import { CONFIG_FILE } from "../utils/paths.js";
import { ensureHome } from "../services/storage.js";
import { saveApiKey } from "../services/auth.js";
import { getTheme } from "../outputStyles/themes.js";

type Step = "intro" | "gateway" | "key" | "model" | "saving" | "done";

interface Props {
  onFinished: () => void;
}

export const InitWizard: React.FC<Props> = ({ onFinished }) => {
  const theme = getTheme();
  const { exit } = useApp();
  const [step, setStep] = useState<Step>("intro");
  const [gateway, setGateway] = useState("https://infrencex.com");
  const [key, setKey] = useState("");
  const [model, setModel] = useState("kimi-k2.6:cloud");
  const [error, setError] = useState<string>("");

  useEffect(() => {
    if (step === "saving") {
      (async () => {
        try {
          if (!key.startsWith("ix_live_")) throw new Error("API key must start with ix_live_");
          await ensureHome();
          await saveApiKey(key, gateway);
          await writeFile(
            CONFIG_FILE,
            `gateway = "${gateway}"\nmodel = "${model}"\nmax_price_per_million = 5\nmax_tokens = 4096\nsandbox_mode = "workspace-write"\napproval_policy = "on-request"\ntool_protocol = "text"\n`,
            { mode: 0o600 },
          );
          setStep("done");
        } catch (err: any) {
          setError(err.message);
          setStep("key");
        }
      })();
    }
  }, [step, key, gateway, model]);

  useEffect(() => {
    if (step === "done") {
      setTimeout(() => {
        onFinished();
        exit();
      }, 1500);
    }
  }, [step, onFinished, exit]);

  return (
    <Box flexDirection="column" paddingX={1}>
      <Box borderStyle="round" borderColor={theme.accent} paddingX={1} marginBottom={1} flexDirection="column">
        <Text color={theme.accent} bold>InfrenceX CLI — setup</Text>
        <Text dimColor>{
          step === "intro" ? "Press enter to begin." :
          step === "gateway" ? "Step 1/3 — confirm gateway URL." :
          step === "key" ? "Step 2/3 — paste your ix_live_ API key." :
          step === "model" ? "Step 3/3 — pick a default model id." :
          step === "saving" ? "Writing ~/.infrencex/auth.json + config.toml..." :
          "Saved. Launching the CLI..."
        }</Text>
      </Box>

      {step === "intro" && (
        <Box>
          <Text color={theme.accent}>{">"}</Text>
          <Text> </Text>
          <TextInput
            value=""
            onChange={() => undefined}
            onSubmit={() => setStep("gateway")}
            placeholder="press enter to continue"
          />
        </Box>
      )}
      {step === "gateway" && (
        <Box>
          <Text color={theme.accent}>{">"}</Text>
          <Text> </Text>
          <TextInput value={gateway} onChange={setGateway} onSubmit={() => setStep("key")} />
        </Box>
      )}
      {step === "key" && (
        <Box flexDirection="column">
          {error ? <Text color={theme.error}>{error}</Text> : null}
          <Box>
            <Text color={theme.accent}>{">"}</Text>
            <Text> </Text>
            <TextInput
              value={key}
              onChange={setKey}
              onSubmit={() => setStep("model")}
              mask="*"
              placeholder="ix_live_..."
            />
          </Box>
        </Box>
      )}
      {step === "model" && (
        <Box>
          <Text color={theme.accent}>{">"}</Text>
          <Text> </Text>
          <TextInput value={model} onChange={setModel} onSubmit={() => setStep("saving")} />
        </Box>
      )}
      {step === "saving" && <Text dimColor>saving...</Text>}
      {step === "done" && <Text color="green">Setup complete.</Text>}
    </Box>
  );
};
