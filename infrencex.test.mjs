import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { allocatedModels, parseArguments, parseToml, runAgent } from "./infrencex.mjs";

const tempDirs = [];
const servers = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
  await Promise.all(tempDirs.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("InfrenceX CLI", () => {
  it("parses config and command flags", () => {
    expect(parseToml('model = "kimi-k2.6:cloud"\nmax_tokens = 2048\n')).toEqual({
      model: "kimi-k2.6:cloud",
      max_tokens: 2048,
    });
    expect(parseArguments(["exec", "fix tests", "--sandbox", "read-only"])).toEqual({
      positional: ["exec", "fix tests"],
      options: { sandbox: "read-only" },
    });
  });

  it("runs a model tool loop and writes a requested file", async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), "infrencex-cli-"));
    tempDirs.push(workspace);
    let turn = 0;
    const server = createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += chunk;
      turn += 1;
      response.setHeader("content-type", "application/json");
      if (turn === 1) {
        response.end(JSON.stringify({
          choices: [{
            message: {
              role: "assistant",
              content: "",
              tool_calls: [{
                id: "call_write",
                type: "function",
                function: { name: "write_file", arguments: JSON.stringify({ path: "result.txt", content: "done\n" }) },
              }],
            },
          }],
          infrencex: { receipt_id: "rcpt_1", total_cost_usd: 0.001, latency_ms: 1 },
        }));
      } else {
        expect(JSON.parse(body).messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "call_write" });
        response.end(JSON.stringify({
          choices: [{ message: { role: "assistant", content: "Task complete." } }],
          infrencex: { receipt_id: "rcpt_2", total_cost_usd: 0.001, latency_ms: 1 },
        }));
      }
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    servers.push(server);
    const address = server.address();
    const config = {
      gateway: `http://127.0.0.1:${address.port}`,
      model: "test-model",
      tool_protocol: "native",
      max_tokens: 100,
      max_price_per_million: 5,
      sandbox_mode: "workspace-write",
      approval_policy: "never",
      command_timeout_ms: 10_000,
      workspace,
    };
    const session = { id: "test-session", transient: true, model: "test-model", messages: [{ role: "system", content: "test" }], receipts: [] };
    process.env.INFRENCEX_API_KEY = "ix_live_test";
    await runAgent(session, "write result.txt", { config, interactive: false, rl: null });
    delete process.env.INFRENCEX_API_KEY;
    expect(await readFile(path.join(workspace, "result.txt"), "utf8")).toBe("done\n");
    expect(session.receipts).toHaveLength(2);
  });

  it("shows only models allocated to the logged-in key", async () => {
    const server = createServer((request, response) => {
      response.setHeader("content-type", "application/json");
      if (request.url === "/v1/key") {
        response.end(JSON.stringify({ data: { allowedModels: ["b-model"], lifetimeTokensUsed: 10, spentUsd: 0, monthlyLimitUsd: 25 } }));
        return;
      }
      response.end(JSON.stringify({
        data: [
          { id: "a-model", infrencex: { taskType: "chat", bestOutputPrice: 1, sellersOnline: 1 } },
          { id: "b-model", infrencex: { taskType: "chat", bestOutputPrice: 2, sellersOnline: 2 } },
        ],
      }));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    servers.push(server);
    const address = server.address();
    process.env.INFRENCEX_API_KEY = "ix_live_test";
    const result = await allocatedModels({ gateway: `http://127.0.0.1:${address.port}` });
    delete process.env.INFRENCEX_API_KEY;
    expect(result.models.map((model) => model.id)).toEqual(["b-model"]);
    expect(result.models[0].live).toBe(true);
  });
});
