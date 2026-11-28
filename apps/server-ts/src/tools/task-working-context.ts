import { CONTRACT_LINE } from "@arden-hq/protocol/spaces/work"

import type { TaskWorkerSnapshot } from "../persistence/automations/job-prompt.js"
import { contractChangeWords, evidenceWords } from "../persistence/work/contract.js"
import { taskStateWords } from "../prompts/task-state.js"

export const taskWorkingContext = (task: TaskWorkerSnapshot) => ({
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
  space: task.space === undefined ? null : { space_ref: task.space.spaceRef, name: task.space.spaceName },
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
