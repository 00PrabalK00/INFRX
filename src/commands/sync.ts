import type { CommandModule } from "../types/index.js";
import { loadSession, saveSession } from "../services/session.js";
import { deleteRemoteSession, listRemoteSessions, pullSession, pushSession } from "../bridge/sync.js";

export const syncCommand: CommandModule = {
  name: "sync",
  description: "Push, pull, list, or delete sessions on the InfrenceX cloud bridge (cross-device resume).",
  usage: "infrencex sync <push|pull|list|delete> [session-id|--last]",
  async run(ctx) {
    const sub = ctx.positional[1] ?? "list";

    if (sub === "list") {
      const items = await listRemoteSessions(ctx.config);
      if (!items.length) {
        console.log("No remote sessions for this account.");
        return;
      }
      console.log("REMOTE SESSION".padEnd(40), "SIZE".padEnd(10), "UPDATED");
      for (const item of items) {
        console.log(item.id.padEnd(40), `${item.size}B`.padEnd(10), item.updatedAt);
      }
      return;
    }

    if (sub === "push") {
      const id = ctx.positional[2];
      const session = ctx.session ?? (await loadSession(id === "--last" ? "--last" : id, ctx.config.workspace));
      await pushSession(ctx.config, session);
      console.log(`Pushed session ${session.id} (${session.messages.length} messages) to bridge.`);
      return;
    }

    if (sub === "pull") {
      const id = ctx.positional[2];
      if (!id) throw new Error("Usage: infrencex sync pull <session-id>");
      const remote = await pullSession(ctx.config, id);
      await saveSession({ ...remote, workspace: ctx.config.workspace });
      console.log(`Pulled session ${remote.id} (${remote.messages.length} messages) to local store.`);
      console.log(`Resume with: infrencex resume ${remote.id}`);
      return;
    }

    if (sub === "delete") {
      const id = ctx.positional[2];
      if (!id) throw new Error("Usage: infrencex sync delete <session-id>");
      const ok = await deleteRemoteSession(ctx.config, id);
      console.log(ok ? `Deleted remote session ${id}.` : `Remote session ${id} not found.`);
      return;
    }

    throw new Error("Usage: infrencex sync <push|pull|list|delete>");
  },
};
