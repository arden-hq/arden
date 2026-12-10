import { retireBackfill } from "./retire-backfill.js"

export const retireAutomationConfigurationRevisionsBaseline = retireBackfill({
  version: 240,
  backfill: "automation_configuration_revisions_baseline",
  remaining: `SELECT 1 FROM scheduled_tasks AS entity
    WHERE entity.purpose = 'user_automation' AND entity.builtin = 0
      AND NOT EXISTS (SELECT 1 FROM automation_configuration_revisions WHERE task_id = entity.task_id)`
})
