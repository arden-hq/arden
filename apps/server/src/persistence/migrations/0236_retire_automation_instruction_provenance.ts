import { retireBackfill } from "./retire-backfill.js"

export const retireAutomationInstructionProvenance = retireBackfill({
  version: 236,
  backfill: "automation_instruction_provenance",
  remaining: `SELECT 1 FROM scheduled_tasks
    WHERE purpose = 'user_automation' AND instruction_revision_id IS NULL`
})
