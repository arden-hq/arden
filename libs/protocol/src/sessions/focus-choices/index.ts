import { Schema } from "effect"
import { decoderFor, routeFor, strictEncoderFor } from "../../common/boundary.js"
import { encodeSegment, routeSegment } from "../../common/routes.js"
import {
  FocusChoiceSchema,
  ResolveFocusChoiceInputSchema,
  ResolveFocusChoiceResponseSchema
} from "./schema.js"

export {
  FOCUS_CHOICE_DECISION,
  FOCUS_CHOICE_STATUS,
  FOCUS_CHOICE_TARGET,
  focusOpenLabel
} from "./schema.js"
export type * from "./schema.js"

const address = Schema.Struct({ spaceId: routeSegment(), questionId: routeSegment() })
const choicePath = (suffix: "" | "/resolve", message: string) => {
  const encode = routeFor(
    address,
    ({ spaceId, questionId }) =>
      `/spaces/${encodeSegment(spaceId)}/focus-choices/${encodeSegment(questionId)}${suffix}`,
    message
  )
  return (spaceId: string, questionId: string): string => encode({ spaceId, questionId })
}

export const focusChoiceRequests = {
  resolve: strictEncoderFor(
    ResolveFocusChoiceInputSchema,
    "Invalid Focus choice resolution request"
  )
} as const

export const focusChoiceDecoders = {
  choice: decoderFor(FocusChoiceSchema, "Invalid Focus choice"),
  resolved: decoderFor(ResolveFocusChoiceResponseSchema, "Invalid Focus choice resolution")
} as const

export const focusChoiceRoutes = {
  item: choicePath("", "Invalid Focus choice route"),
  resolve: choicePath("/resolve", "Invalid Focus choice resolution route")
} as const
