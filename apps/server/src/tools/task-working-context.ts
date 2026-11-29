import { CONTRACT_LINE } from "@arden-hq/protocol/spaces/work"

import type { TaskWorkerSnapshot } from "../persistence/automations/job-prompt.js"
import { contractChangeWords, evidenceWords } from "../persistence/work/contract.js"
import { taskStateWords } from "../prompts/task-state.js"

export interface TaskWorkingContext {
  readonly task_ref: string
  readonly text: string
  readonly body: string | null
  readonly status: string
  readonly owner: string
  readonly blocked: boolean
  readonly waiting_on: string | null
  readonly block_reason: string | null
  readonly due_at: string | null
  readonly next_attempt_at: string | null
  readonly updated_at: string
  readonly space: { readonly space_ref: string; readonly name: string } | null
  readonly state: string | null
  readonly open_question: { readonly prompt: string; readonly asked_at: string } | null
  readonly comments: ReadonlyArray<{
    readonly author: string
    readonly body: string
    readonly created_at: string
  }>
  readonly history: ReadonlyArray<{ readonly at: string; readonly summary: string }>
  readonly saved_files: ReadonlyArray<{
    readonly ref: string
    readonly name: string
    readonly saved_at: string
  }>
  readonly stalled_runs: number
  readonly contract: {
    readonly lines: ReadonlyArray<{
      readonly line: string
      readonly kind: string
      readonly text: string
      readonly rejected?: string | null
      readonly met_by?: ReadonlyArray<string>
    }>
    readonly proposed: ReadonlyArray<string>
  }
}

export const taskWorkingContext = (task: TaskWorkerSnapshot): TaskWorkingContext => ({
  task_ref: task.taskRef,
  text: task.text,
  body: task.body ?? null,
  status: task.status,
  owner: task.owner,
  blocked: task.blocked,
  waiting_on: task.waitingOn ?? null,
  block_reason: task.blockReason ?? null,
  due_at: task.dueAt ?? null,
  next_attempt_at: task.nextAttemptAt ?? null,
  updated_at: task.updatedAt,
  space:
    task.space === undefined
      ? null
      : { space_ref: task.space.spaceRef, name: task.space.spaceName },
  state: task.state === undefined ? null : taskStateWords(task.state),
  open_question:
    task.openQuestion === undefined
      ? null
      : { prompt: task.openQuestion.prompt, asked_at: task.openQuestion.askedAt },
  comments: task.comments.map((comment) => ({
    author: comment.author,
    body: comment.body,
    created_at: comment.createdAt
  })),
  history: task.history,
  saved_files: task.saved.map((file) => ({
    ref: file.ref,
    name: file.name,
    saved_at: file.createdAt
  })),
  stalled_runs: task.stalledRuns,
  contract: {
    lines: task.contract.lines.map((line) => ({
      line: `L${line.lineId}`,
      kind: line.kind,
      text: line.text,
      ...(line.kind === CONTRACT_LINE.decision ? { rejected: line.rejected ?? null } : {}),
      ...(line.kind === CONTRACT_LINE.criterion
        ? { met_by: line.evidence.map((entry) => evidenceWords(entry.evidence)) }
        : {})
    })),
    proposed: task.contract.pending.map((pending) => contractChangeWords(pending.change))
  }
})
