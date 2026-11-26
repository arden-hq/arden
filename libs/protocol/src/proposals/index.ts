import { decoderFor, makeEncoder, runBoundary } from "../common/boundary.js"
import type { ResolveTaskProposalInput, TaskProposalScope } from "./contracts.js"
import {
  ResolveTaskProposalResponseSchema,
  TaskProposalListSchema,
  TaskProposalSchema,
  TaskProposalConflictSchema,
  encodeResolveTaskProposalRequestEffect
} from "./schema.js"
import { encodeTaskProposalListPathEffect, encodeTaskProposalResolvePathEffect } from "./routes.js"

export * from "./contracts.js"

export const taskProposalDecoders = {
  conflict: decoderFor(TaskProposalConflictSchema, "Invalid Task proposal conflict"),
  proposal: decoderFor(TaskProposalSchema, "Invalid Task proposal"),
  list: decoderFor(TaskProposalListSchema, "Invalid Task proposal list"),
  resolve: decoderFor(ResolveTaskProposalResponseSchema, "Invalid Task proposal resolution")
} as const

export const taskProposalRequests = {
  resolve: makeEncoder<ResolveTaskProposalInput>(
    encodeResolveTaskProposalRequestEffect,
    "Invalid Task proposal resolution request"
  )
} as const

export const taskProposalRoutes = {
  list(scope: TaskProposalScope): string {
    return runBoundary(
      encodeTaskProposalListPathEffect(scope),
      "Invalid Task proposal list route",
      "encode"
    )
  },
  resolve(proposalId: string): string {
    return runBoundary(
      encodeTaskProposalResolvePathEffect(proposalId),
      "Invalid Task proposal resolution route",
      "encode"
    )
  }
} as const
