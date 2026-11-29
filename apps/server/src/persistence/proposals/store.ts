import { type TaskSourceRecord } from "../work/task-record.js"
import { type KeyedTaskDraft } from "../work/task-input.js"
import type { RecordedHistoryInput, RecordedHistoryPage } from "../history.js"
import { storeReasons } from "../errors.js"
import type {
  ResolveTaskProposalInput,
  ResolveTaskProposalResponse,
  TaskProposal,
  TaskProposalList,
  TaskProposalScope
} from "@arden-hq/protocol/proposals"
import type { SpaceTaskCaptureInput } from "@arden-hq/protocol/spaces/work"
import { Context, Effect, Schema } from "effect"
import type { TaskProposalConflictError } from "./conflict.js"

export interface ProposeSpaceTaskInput {
  readonly spaceId: string | undefined
  readonly runId: string
  readonly sessionId: string
  readonly toolCallId: string
  readonly input: KeyedTaskDraft
  readonly capture: SpaceTaskCaptureInput
  readonly sources: ReadonlyArray<TaskSourceRecord>
  readonly inferenceSnapshot: string
}

export interface TaskProposalSettlementAuthority {
  readonly memory: ReadonlyArray<{
    readonly page_ref: string
    readonly revision: string
  }>
}

export class TaskProposalStoreError extends Schema.TaggedError<TaskProposalStoreError>()(
  "TaskProposalStoreError",
  {
    reason: storeReasons(["invalid", "not_found", "conflict", "storage"]),
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

type Result<A> = Effect.Effect<A, TaskProposalStoreError>
export type ProposalResult<A> = Effect.Effect<A, TaskProposalStoreError | TaskProposalConflictError>

export class TaskProposalStore extends Context.Service<
  TaskProposalStore,
  {
    readonly history: (input: RecordedHistoryInput) => Result<RecordedHistoryPage>
    readonly list: (scope: TaskProposalScope) => Result<TaskProposalList>
    readonly get: (proposalId: string) => Result<TaskProposal | undefined>
    readonly propose: (input: ProposeSpaceTaskInput) => Result<TaskProposal>
    readonly expireOffers: () => Result<number>
    readonly memoryScope: (proposalId: string) => Result<string | undefined>
    readonly resolve: (
      proposalId: string,
      input: ResolveTaskProposalInput,
      authority: TaskProposalSettlementAuthority
    ) => ProposalResult<ResolveTaskProposalResponse>
  }
>()("@arden-hq/server/persistence/proposals/TaskProposalStore") {}
