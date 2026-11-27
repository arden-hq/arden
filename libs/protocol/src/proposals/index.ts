import { Schema } from "effect"
import { decoderFor, routeFor, strictEncoderFor } from "../common/boundary.js"
import { appendSearch, encodeSegment, routeSegment } from "../common/routes.js"
import {
  ResolveTaskProposalInputSchema,
  ResolveTaskProposalResponseSchema,
  TASK_PROPOSAL_PLACEMENT,
  TaskProposalConflictSchema,
  TaskProposalListSchema,
  TaskProposalSchema
} from "./schema.js"

export * from "./schema.js"

const scopeSchema = Schema.Union([
  Schema.Struct({ place: Schema.Literal(TASK_PROPOSAL_PLACEMENT.space), spaceId: routeSegment() }),
  Schema.Struct({ place: Schema.Literal(TASK_PROPOSAL_PLACEMENT.chat), sessionId: routeSegment() })
])

export const taskProposalDecoders = {
  conflict: decoderFor(TaskProposalConflictSchema, "Invalid Task proposal conflict"),
  proposal: decoderFor(TaskProposalSchema, "Invalid Task proposal"),
  list: decoderFor(TaskProposalListSchema, "Invalid Task proposal list"),
  resolve: decoderFor(ResolveTaskProposalResponseSchema, "Invalid Task proposal resolution")
} as const

export const taskProposalRequests = {
  resolve: strictEncoderFor(
    ResolveTaskProposalInputSchema,
    "Invalid Task proposal resolution request"
  )
} as const

export const taskProposalRoutes = {
  list: routeFor(
    scopeSchema,
    (decoded) =>
      appendSearch("/proposals", [
        ["place", decoded.place],
        ["space_id", decoded.place === TASK_PROPOSAL_PLACEMENT.space ? decoded.spaceId : undefined],
        [
          "session_id",
          decoded.place === TASK_PROPOSAL_PLACEMENT.chat ? decoded.sessionId : undefined
        ]
      ]),
    "Invalid Task proposal list route"
  ),
  resolve: routeFor(
    routeSegment(),
    (proposalId) => `/proposals/${encodeSegment(proposalId)}/resolve`,
    "Invalid Task proposal resolution route"
  )
} as const
