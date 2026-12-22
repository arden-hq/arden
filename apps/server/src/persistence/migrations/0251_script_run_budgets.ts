import type { Migration } from "./index.js"

export const SCRIPT_RUN_BUDGETS_TABLE_SQL = `CREATE TABLE script_run_budgets (
      root_run_id TEXT PRIMARY KEY NOT NULL REFERENCES chat_runs(run_id) ON DELETE CASCADE,
      agent_limit INTEGER CHECK(agent_limit > 0),
      launches INTEGER NOT NULL DEFAULT 0 CHECK(launches >= 0 AND (agent_limit IS NULL OR launches <= agent_limit)),
      subcalls INTEGER NOT NULL DEFAULT 0 CHECK(subcalls >= 0)
    )`

export const scriptRunBudgets: Migration = {
  version: 251,
  name: "script_run_budgets",
  foreignKeys: { kind: "enforced" },
  up: (database) => database.exec(SCRIPT_RUN_BUDGETS_TABLE_SQL)
}
