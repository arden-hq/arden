import type { Migration } from "./index.js"

export const SPACE_TASKS_UPDATED_INDEX =
  "CREATE INDEX idx_space_tasks_updated ON space_tasks(updated_at DESC, item_id DESC)"

export const SPACE_TASKS_SPACE_UPDATED_INDEX =
  "CREATE INDEX idx_space_tasks_space_updated ON space_tasks(space_id, updated_at DESC, item_id DESC)"

export const SPACE_TASKS_HOME_UPDATED_INDEX =
  "CREATE INDEX idx_space_tasks_home_updated ON space_tasks(home_session_id, updated_at DESC, item_id DESC)"

export const spaceTasksWorkPageIndexes: Migration = {
  version: 231,
  name: "space_tasks_work_page_indexes",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.exec(SPACE_TASKS_UPDATED_INDEX)
    database.exec(SPACE_TASKS_SPACE_UPDATED_INDEX)
    database.exec(SPACE_TASKS_HOME_UPDATED_INDEX)
    database.exec("DROP INDEX idx_space_tasks_home_session_id")
  }
}
