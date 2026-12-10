import { retireBackfill } from "./retire-backfill.js"

export const retireScriptExecutionProgress = retireBackfill({
  version: 233,
  backfill: "script_execution_progress",
  remaining: "SELECT 1 FROM code_mode_scripts WHERE progress_json IS NULL"
})
