import { Context, type Effect } from "effect"
import type { TaskWriteProof } from "./completion-write.js"
import type { WorkStoreError } from "./store.js"
import type { TaskDirectionReceipt } from "./task-direction.js"
import type { TaskPatch } from "./task-patch.js"

export const TASK_DONE_RECEIPT = {
  savedFile: "saved_file",
  call: "call",
  missing: "missing"
} as const

export type TaskDoneReceipt =
  | {
      readonly kind: typeof TASK_DONE_RECEIPT.savedFile
      readonly name: string
      readonly requirement: string
      readonly excerpt: string | undefined
    }
  | {
      readonly kind: typeof TASK_DONE_RECEIPT.call
      readonly toolCallId: string
      readonly toolName: string
      readonly requirement: string
      readonly wrote: boolean
      readonly proof: TaskWriteProof
      readonly draft: boolean
      readonly args: string
      readonly result: string
    }
  | {
      readonly kind: typeof TASK_DONE_RECEIPT.missing
      readonly cited: string
      readonly requirement: string
    }

export interface TaskDoneCriterion {
  readonly lineId: number
  readonly text: string
  readonly receipts: ReadonlyArray<TaskDoneReceipt>
}

export interface TaskDoneDossier {
  readonly itemId: string
  readonly direction: TaskDirectionReceipt
  readonly text: string
  readonly body: string | undefined
  readonly rules: ReadonlyArray<string>
  readonly criteria: ReadonlyArray<TaskDoneCriterion>
  readonly cited: ReadonlyArray<TaskDoneReceipt>
}

export class TaskDoneDossiers extends Context.Service<
  TaskDoneDossiers,
  {
    readonly read: (input: {
      readonly itemId: string
      readonly runId: string
      readonly evidence: NonNullable<TaskPatch["completion_evidence"]>
    }) => Effect.Effect<TaskDoneDossier | undefined, WorkStoreError>
  }
>()("@arden-hq/server/persistence/work/TaskDoneDossiers") {}
