import { routeFor, strictEncoderFor } from "../../common/boundary.js"
import { encodeSegment, routeSegment } from "../../common/routes.js"
import { AcknowledgeSpaceContinuityRequestSchema } from "./schema.js"

export { RENDERED_CONTINUITY_RECORD, SEEN_ACKNOWLEDGEMENT } from "./schema.js"
export type * from "./schema.js"

export const spaceContinuityRequests = {
  acknowledge: strictEncoderFor(
    AcknowledgeSpaceContinuityRequestSchema,
    "Invalid Space continuity acknowledgement"
  )
} as const

export const spaceContinuityRoutes = {
  state: routeFor(
    routeSegment(),
    (spaceId) => `/spaces/${encodeSegment(spaceId)}/continuity/state`,
    "Invalid Space continuity route"
  ),
  acknowledge: routeFor(
    routeSegment(),
    (spaceId) => `/spaces/${encodeSegment(spaceId)}/continuity/acknowledge`,
    "Invalid Space continuity route"
  )
} as const
