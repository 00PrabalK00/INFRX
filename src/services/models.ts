import type { Allocation, AllocationEntry, Config } from "../types/index.js";
import { api } from "./api.js";

export async function allocatedModels(config: Config): Promise<Allocation> {
  const [keyResult, modelResult] = await Promise.all([
    api(config, "/v1/key"),
    api(config, "/v1/models"),
  ]);
  const key = keyResult.data;
  const liveModels: any[] = modelResult.data ?? [];
  const allowed: string[] = key.allowedModels ?? [];
  const ids = allowed.length ? allowed : liveModels.map((model: any) => model.id);
  const models: AllocationEntry[] = ids.map((id: string) => {
    const live = liveModels.find((model: any) => model.id === id);
    return {
      id,
      live: Boolean(live),
      taskType: live?.infrencex?.taskType ?? "unknown",
      outputPrice: live?.infrencex?.bestOutputPrice,
      sellers: live?.infrencex?.sellersOnline ?? 0,
    };
  });
  return { key, models };
}

export async function selectUsableModel(config: Config): Promise<Allocation> {
  const allocation = await allocatedModels(config);
  const allowed = allocation.key.allowedModels ?? [];
  if (allowed.length && !allowed.includes(config.model)) {
    config.model = allowed.includes(allocation.key.defaultModel ?? "")
      ? allocation.key.defaultModel!
      : allowed[0]!;
  } else if (!config.model && allocation.key.defaultModel) {
    config.model = allocation.key.defaultModel;
  }
  return allocation;
}
