import { retireBackfill } from "./retire-backfill.js"

export const retireSpaceTaskRevisionsBaseline = retireBackfill({
  version: 237,
  backfill: "space_task_revisions_baseline",
  remaining: `SELECT 1 FROM space_tasks AS entity
    WHERE NOT EXISTS (SELECT 1 FROM space_task_revisions WHERE item_id = entity.item_id)`
})
