import type { Migration } from "./index.js"

export const SPACE_REF_COLUMN = "ALTER TABLE spaces ADD COLUMN space_ref TEXT"

export const SPACE_REF_INDEX =
  "CREATE UNIQUE INDEX idx_spaces_space_ref ON spaces(space_ref) WHERE space_ref IS NOT NULL"

export const TASK_REF_COLUMN = "ALTER TABLE space_tasks ADD COLUMN task_ref TEXT"

export const TASK_REF_INDEX =
  "CREATE UNIQUE INDEX idx_space_tasks_task_ref ON space_tasks(task_ref) WHERE task_ref IS NOT NULL"

export const spaceTaskRefs: Migration = {
  version: 211,
  name: "space_task_refs",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.exec(SPACE_REF_COLUMN)
    database.exec(SPACE_REF_INDEX)
    database.exec(TASK_REF_COLUMN)
    database.exec(TASK_REF_INDEX)
  }
}
