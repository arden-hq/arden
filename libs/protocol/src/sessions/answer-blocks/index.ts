import { Schema } from "effect"
import { decoderFor, routeFor, strictEncoderFor } from "../../common/boundary.js"
import { encodeSegment, routeSegment } from "../../common/routes.js"
import { NonNegativeIntSchema } from "../../common/schema.js"
import {
  AnswerBlockStatesSchema,
  SaveAnswerBlockInputSchema,
  SavedAnswerBlockSchema
} from "./schema.js"

export type * from "./schema.js"

const statesPath = (sessionId: string): string =>
  `/sessions/${encodeSegment(sessionId)}/answer-blocks`

const blockRoute = routeFor(
  Schema.Struct({
    sessionId: routeSegment(),
    messageId: routeSegment(),
    blockIndex: NonNegativeIntSchema
  }),
  ({ sessionId, messageId, blockIndex }) =>
    `${statesPath(sessionId)}/${encodeSegment(messageId)}/${blockIndex}`,
  "Invalid answer block route"
)

export const answerBlockDecoders = {
  states: decoderFor(AnswerBlockStatesSchema, "Invalid answer block values"),
  saved: decoderFor(SavedAnswerBlockSchema, "Invalid saved answer block")
} as const

export const answerBlockRequests = {
  save: strictEncoderFor(SaveAnswerBlockInputSchema, "Invalid answer block values request")
} as const

export const answerBlockRoutes = {
  states: routeFor(routeSegment(), statesPath, "Invalid answer block values route"),
  block: (sessionId: string, messageId: string, blockIndex: number): string =>
    blockRoute({ sessionId, messageId, blockIndex })
} as const
