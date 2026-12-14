import type { JobLeaseRef } from "@arden-hq/jobs"
import { Context, Effect, Schema } from "effect"
import type { AutomationId } from "../automations/model.js"
import type { TaskWorkerSource } from "../automations/job-prompt.js"
import type { PostTask } from "./model.js"

export class PostStoreError extends Schema.TaggedError<PostStoreError>()("PostStoreError", {
  reason: Schema.Literals(["invalid", "conflict", "storage"] as const),
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect())
}) {}

export interface PostInput {
  readonly automationId: AutomationId
  readonly attemptId: number
  readonly toolCallId?: string | undefined
  readonly lease: JobLeaseRef
  readonly runId: string
  readonly spaceId?: string | undefined
  readonly spaceRef?: string | undefined
  readonly text: string
  readonly draftRefs?: ReadonlyArray<string> | undefined
  readonly task: PostTask | undefined
  readonly itemIds: ReadonlyArray<string>
}

export interface EnqueuePrepInput {
  readonly automationId: AutomationId
  readonly attemptId: number
  readonly toolCallId?: string | undefined
  readonly lease: JobLeaseRef
  readonly runId: string
  readonly spaceId?: string | undefined
  readonly spaceRef?: string | undefined
  readonly title: string
  readonly brief: string
  readonly contextNote: string
  readonly itemIds: ReadonlyArray<string>
}

export interface PostedMessage {
  readonly sessionId: string
  readonly messageId: string
}

export interface PostDelivery {
  readonly deliveryId: string
  readonly attempt: number
}

export interface PendingPostPrep {
  readonly prepId: string
  readonly spaceId: string
  readonly spaceRef: string
  readonly spaceName: string
  readonly spaceInstructions: string | undefined
  readonly pagePath: string | undefined
  readonly sessionId: string
  readonly title: string
  readonly brief: string
  readonly contextNote: string
  readonly itemIds: ReadonlyArray<string>
  readonly sources: ReadonlyArray<TaskWorkerSource>
}

export type ClaimedPostPrep =
  | { readonly kind: "none" }
  | { readonly kind: "claimed"; readonly prep: PendingPostPrep }
  | {
      readonly kind: "already_settled"
      readonly status: "queued" | "delivered" | "skipped" | "failed"
      readonly runId: string | null
    }

export class PostStore extends Context.Service<
  PostStore,
  {
    readonly post: (input: PostInput) => Effect.Effect<PostedMessage, PostStoreError>
    readonly enqueuePrep: (
      input: EnqueuePrepInput
    ) => Effect.Effect<{ readonly prepId: string | null }, PostStoreError>
    readonly pendingDeliveries: () => Effect.Effect<ReadonlyArray<PostDelivery>, PostStoreError>
    readonly nextDeliveryAttemptAt: (
      asOf: number
    ) => Effect.Effect<number | undefined, PostStoreError>
    readonly deliver: (delivery: PostDelivery) => Effect.Effect<boolean, PostStoreError>
    readonly defer: (delivery: PostDelivery, cause: string) => Effect.Effect<void, PostStoreError>
    readonly claimPendingPrep: (input: {
      readonly attemptId: number
      readonly lease: JobLeaseRef
    }) => Effect.Effect<ClaimedPostPrep, PostStoreError>
    readonly completePrep: (input: {
      readonly prepId: string
      readonly attemptId: number
      readonly lease: JobLeaseRef
      readonly runId: string
      readonly replyText?: string | undefined
    }) => Effect.Effect<
      {
        readonly queued: boolean
        readonly messageId: string | null
        readonly sharedDrafts: number
      },
      PostStoreError
    >
    readonly skipPrep: (input: {
      readonly prepId: string
      readonly attemptId: number
      readonly lease: JobLeaseRef
      readonly runId?: string | undefined
      readonly status: "skipped" | "failed"
    }) => Effect.Effect<void, PostStoreError>
    readonly triageContext: () => Effect.Effect<string, PostStoreError>
  }
>()("@arden-hq/server/persistence/posts/PostStore") {}
