import { Effect } from "effect"
import type { SqlClient } from "effect/unstable/sql"

import { taskFileRef } from "../work/store.js"

export interface TaskFileCite {
  readonly name?: string | undefined
  readonly attachment_id?: number | undefined
}

export interface TaskFile {
  readonly attachment_id: number
  readonly name: string
  readonly created_at: string
}

export const TASK_FILE_MATCH = {
  found: "found",
  missing: "missing",
  ambiguous: "ambiguous"
} as const

export type TaskFileMatch =
  | { readonly kind: typeof TASK_FILE_MATCH.found; readonly file: TaskFile }
  | { readonly kind: typeof TASK_FILE_MATCH.missing }
  | { readonly kind: typeof TASK_FILE_MATCH.ambiguous; readonly refs: ReadonlyArray<string> }

export const findTaskFile = Effect.fn("TaskFiles.find")(function* (
  sql: SqlClient.SqlClient,
  itemId: string,
  cite: TaskFileCite
) {
  const files = yield* sql<TaskFile>`SELECT attachment_id, name, created_at
    FROM space_task_attachments
    WHERE item_id = ${itemId} AND size > 0 AND length(data) = size
    ORDER BY attachment_id`
  const matches = matchingFiles(files, cite)
  const [only, other] = matches
  if (only === undefined) return { kind: TASK_FILE_MATCH.missing } satisfies TaskFileMatch
  if (other === undefined)
    return { kind: TASK_FILE_MATCH.found, file: only } satisfies TaskFileMatch
  return {
    kind: TASK_FILE_MATCH.ambiguous,
    refs: matches.map(taskFileRef)
  } satisfies TaskFileMatch
})

const matchingFiles = (
  files: ReadonlyArray<TaskFile>,
  cite: TaskFileCite
): ReadonlyArray<TaskFile> => {
  if (cite.attachment_id !== undefined)
    return files.filter((file) => file.attachment_id === cite.attachment_id)
  if (cite.name === undefined) return []
  const given = cite.name
  const byRef = files.filter((file) => taskFileRef(file) === given)
  return byRef.length > 0 ? byRef : files.filter((file) => file.name === given)
}

export const taskFileProblem = (
  match: Exclude<TaskFileMatch, { readonly kind: typeof TASK_FILE_MATCH.found }>,
  given: string
): string =>
  match.kind === TASK_FILE_MATCH.missing
    ? `This Task has no saved result named ${JSON.stringify(given)}.`
    : `Several saved files of this Task are named ${JSON.stringify(given)}. Cite one by its ref: ${match.refs.join(", ")}.`
