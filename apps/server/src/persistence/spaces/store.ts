import { type SnapshotRecord } from "../work/task-record.js"
import type { MutationOperationIdentity } from "../tools/mutation-receipt.js"
import type { RecordedHistoryInput, RecordedHistoryPage, RecordedHistoryError } from "../history.js"
import { storeErrorFields } from "../errors.js"
import type {
  CreateSpaceInput,
  SpaceArchiveResponse,
  SpaceKind,
  SpaceProactivity,
  SpacesOverview,
  TaskInferencePolicy,
  UpdateSpaceInput
} from "@arden-hq/protocol/spaces"
import { SPACE_KIND } from "@arden-hq/protocol/spaces"
import { Context, Effect, Schema } from "effect"
import type { StoredMarkLook } from "./mark.js"

export const INSTRUCTIONS_SOURCE = { manual: "manual", generated: "generated" } as const

export type SpaceInstructionsSource = (typeof INSTRUCTIONS_SOURCE)[keyof typeof INSTRUCTIONS_SOURCE]

export interface SpaceRecord {
  readonly inference: TaskInferencePolicy
  readonly proactivity: SpaceProactivity
  readonly space_id: string
  readonly space_ref: string
  readonly kind: SpaceKind
  readonly name: string
  readonly instructions: string | null
  readonly instructions_source: SpaceInstructionsSource | null
  readonly page_path: string | null
  readonly mark: StoredMarkLook | null
  readonly created_at: string
  readonly updated_at: string
  readonly archived_at: string | null
}

export type PersistedSpace = SpaceRecord & { readonly page_id: string | null }

interface SpaceSessionRecord {
  readonly session_id: string
  readonly session_ref: string
  readonly name: string | null
  readonly last_line: string | null
  readonly summary: string | null
  readonly last_activity: string
}

export interface SpaceDetailRecord {
  readonly space: SpaceRecord
  readonly conversation_session_id: string | null
  readonly sessions: ReadonlyArray<SpaceSessionRecord>
  readonly work: SnapshotRecord
  readonly settled_task_count: number
}

interface SpaceDetailCountsRecord {
  readonly open_tasks: number
  readonly tasks: number
  readonly chats: number
}

export interface SpaceDetailSummaryRecord {
  readonly space: SpaceRecord
  readonly conversation_session_id: string | null
  readonly counts: SpaceDetailCountsRecord
}

export const SPACE_DETAIL_VIEW = {
  context: "context",
  instructions: "instructions",
  board: "board"
} as const

export type SpaceDetailView =
  | {
      readonly kind: typeof SPACE_DETAIL_VIEW.context
      readonly recentChats: number
      readonly settledTaskLimit: number
      readonly includeTaskIds?: ReadonlyArray<string>
    }
  | {
      readonly kind: typeof SPACE_DETAIL_VIEW.instructions
      readonly openTaskLimit: number
    }
  | {
      readonly kind: typeof SPACE_DETAIL_VIEW.board
      readonly settledTaskLimit: number
      readonly commentsPerTask: number
    }

export interface SpaceBindingRow {
  readonly space_id: string
  readonly page_id: string | null
  readonly page_path: string | null
}

export interface SpacePageBinding {
  readonly pageId: string
  readonly pagePath: string
}

declare const checkedFree: unique symbol
export type FreeSpacePage = SpacePageBinding & { readonly [checkedFree]: true }

export const spaceChoices = (
  spaces: ReadonlyArray<{ readonly space_ref: string; readonly name: string }>
): string =>
  spaces.length === 0
    ? "There is no active Space."
    : `Pass space_ref, one of: ${spaces.map((space) => `${space.name} (${space.space_ref})`).join(", ")}.`

export const archiveRefusal = (space: { readonly kind: SpaceKind }): string | undefined =>
  space.kind === SPACE_KIND.main ? "The Main Space cannot be archived." : undefined

export class SpaceStoreError extends Schema.TaggedError<SpaceStoreError>()("SpaceStoreError", {
  ...storeErrorFields({
    operations: [
      "list",
      "create",
      "get",
      "update",
      "archive",
      "restore",
      "delete",
      "page",
      "detail",
      "overview",
      "page_binding"
    ],
    reasons: ["invalid", "conflict", "storage"]
  }),
  spaceId: Schema.optionalKey(Schema.NonEmptyString)
}) {}

export class SpaceStore extends Context.Service<
  SpaceStore,
  {
    readonly history: (
      input: RecordedHistoryInput
    ) => Effect.Effect<RecordedHistoryPage, RecordedHistoryError>
    readonly list: () => Effect.Effect<ReadonlyArray<PersistedSpace>, SpaceStoreError>
    readonly listArchived: () => Effect.Effect<ReadonlyArray<PersistedSpace>, SpaceStoreError>
    readonly getByRef: (
      spaceRef: string,
      includeArchived?: boolean
    ) => Effect.Effect<PersistedSpace | null, SpaceStoreError>
    readonly create: (
      input: CreateSpaceInput,
      mutation?: MutationOperationIdentity
    ) => Effect.Effect<PersistedSpace, SpaceStoreError>
    readonly get: (
      spaceId: string,
      includeArchived?: boolean
    ) => Effect.Effect<PersistedSpace | null, SpaceStoreError>
    readonly update: (
      spaceId: string,
      input: UpdateSpaceInput,
      runId?: string,
      toolCallId?: string
    ) => Effect.Effect<PersistedSpace | null, SpaceStoreError>
    readonly setGeneratedInstructions: (
      spaceId: string,
      instructions: string
    ) => Effect.Effect<PersistedSpace | null, SpaceStoreError>
    readonly bindPage: (
      spaceId: string,
      page: FreeSpacePage
    ) => Effect.Effect<PersistedSpace | null, SpaceStoreError>
    readonly archive: (
      spaceId: string,
      mutation?: MutationOperationIdentity
    ) => Effect.Effect<SpaceArchiveResponse | null, SpaceStoreError>
    readonly restore: (
      spaceId: string,
      page: FreeSpacePage | null
    ) => Effect.Effect<PersistedSpace | null, SpaceStoreError>
    readonly permanentDelete: (spaceId: string) => Effect.Effect<boolean, SpaceStoreError>
    readonly detail: (
      spaceId: string,
      view: SpaceDetailView
    ) => Effect.Effect<SpaceDetailRecord | null, SpaceStoreError>
    readonly detailSummary: (
      spaceId: string
    ) => Effect.Effect<SpaceDetailSummaryRecord | null, SpaceStoreError>
    readonly overview: () => Effect.Effect<SpacesOverview, SpaceStoreError>
    readonly setPinned: (spaceIds: ReadonlyArray<string>) => Effect.Effect<void, SpaceStoreError>
    readonly activeBindings: () => Effect.Effect<ReadonlyArray<SpaceBindingRow>, SpaceStoreError>
  }
>()("@arden-hq/server/persistence/spaces/SpaceStore") {}
