import type { CommandModule } from "../types/index.js";
import { listRoleAssignments } from "../services/modelRouter.js";

export const routeCommand: CommandModule = {
  name: "route",
  description: "Show the current model routing table (which model serves which agent role).",
  run(ctx) {
    const rows = listRoleAssignments(ctx.config);
    console.log("Agent role  Model                            Source");
    console.log("──────────  ───────────────────────────────  ──────");
    for (const row of rows) {
      console.log(`${row.role.padEnd(10)}  ${row.model.padEnd(32)}  ${row.source}`);
    }
    console.log(
      "\nOverride in ~/.infrencex/config.toml (model_planner, model_implementer, …)\n" +
      "or via env vars (INFRENCEX_MODEL_PLANNER, INFRENCEX_MODEL_REVIEWER, …).",
    );
  },
};
