import type { Config, Session } from "../types/index.js";
import { api } from "../services/api.js";

export interface RemoteSessionMeta {
  id: string;
  size: number;
  updatedAt: string;
}

export async function pushSession(config: Config, session: Session): Promise<void> {
  await api(config, `/api/cli/sessions/${encodeURIComponent(session.id)}`, {
    method: "PUT",
    body: JSON.stringify(session),
  });
}

export async function pullSession(config: Config, sessionId: string): Promise<Session> {
  const result = await api(config, `/api/cli/sessions/${encodeURIComponent(sessionId)}`);
  return result.data as Session;
}

export async function listRemoteSessions(config: Config): Promise<RemoteSessionMeta[]> {
  const result = await api(config, "/api/cli/sessions");
  return (result.data ?? []) as RemoteSessionMeta[];
}

export async function deleteRemoteSession(config: Config, sessionId: string): Promise<boolean> {
  const result = await api(config, `/api/cli/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE" });
  return Boolean(result.data?.deleted);
}
