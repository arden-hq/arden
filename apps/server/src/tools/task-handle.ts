import { unsavedTaskRevision } from "../persistence/work/inference.js"
import { observedKey, type ServerRunContext } from "./run-context.js"

export const TASK_USER_FACING =
  "The user reads this: plain words, no tool names, ids or internal terms — write 'ask which role to apply for', never 'ask with ask_user'."

export const TASK_TEXT_DESCRIPTION = `The row the user sees, at most 80 characters: the next action in everyday words, starting with its verb. Name the concrete object and outcome, not a process: 'Draft LiveKit application answers', not 'Review LiveKit route'. When owner is user, say exactly what the user must do: 'Sign and return the lease to Anna'. Put scope, evidence and caveats in body. ${TASK_USER_FACING}`

export const TASK_BODY_DESCRIPTION = `Longer Task context. When owner is user, open with one sentence naming what they must do and what Arden has already prepared, then the evidence. State any known deadline here. ${TASK_USER_FACING}`

export const TASK_OWNER_DESCRIPTION =
  "Who owns the next action. worker (default): Arden can do it, including when it only needs the user's decision: keep the Task and ask with ask_user, whose answer buttons appear in Chat and the Task peek. user: only for an action the user must take outside Arden, such as signing, submitting, paying or calling, once everything Arden can prepare is done. external: waiting on someone else. Never give the user a Task to decide, read or review; ask instead."

export const TASK_SPACE_RULE =
  "File a Task on the Space whose purpose owns its outcome. Evidence seen on this Space that belongs to another Space's work is not a Task here."

export const taskRevision = (task: {
  readonly item_id: string
  readonly history_revision: string | null
}): string => task.history_revision ?? unsavedTaskRevision(task.item_id)

export const namedLink = (label: string, url: string): string =>
  `[${label.replace(/[\\[\]]/g, "\\$&").replace(/[\r\n]+/g, " ")}](${url})`

export const taskUrl = (task: { readonly task_ref: string }): string =>
  `arden:task/${encodeURIComponent(task.task_ref)}`

export const taskHandle = (
  run: Pick<ServerRunContext, "observations">,
  task: {
    readonly item_id: string
    readonly stable_key: string
    readonly history_revision: string | null
  }
): string => {
  run.observations.observe(observedKey.task(task.item_id), taskRevision(task))
  return `key ${task.stable_key}`
}
