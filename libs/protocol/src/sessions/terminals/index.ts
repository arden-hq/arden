import { Schema } from "effect"
import { decoderFor, routeFor, strictEncoderFor } from "../../common/boundary.js"
import { appendSearch, encodeSegment, routeSegment } from "../../common/routes.js"
import {
  SessionTerminalsResponseSchema,
  TerminalActionResponseSchema,
  TerminalInputRequestSchema,
  TerminalInputResponseSchema,
  TerminalOutputResponseSchema
} from "./schema.js"

export { TERMINAL_ACCESS, TERMINAL_INPUT_STATUS, TERMINAL_STATE } from "./schema.js"
export type * from "./schema.js"

const TerminalRouteSchema = Schema.Struct({
  sessionId: routeSegment(),
  terminalId: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
})

const terminalsPath = (sessionId: string): string =>
  `/sessions/${encodeSegment(sessionId)}/terminals`

const terminalItemRoute = routeFor(
  Schema.Struct({
    ...TerminalRouteSchema.fields,
    suffix: Schema.Literals(["", "/stop", "/input"] as const)
  }),
  ({ sessionId, terminalId, suffix }) => `${terminalsPath(sessionId)}/${terminalId}${suffix}`,
  "Invalid terminal route"
)

const terminalOutputRoute = routeFor(
  Schema.Struct({ ...TerminalRouteSchema.fields, after: Schema.Number }),
  ({ sessionId, terminalId, after }) =>
    appendSearch(`${terminalsPath(sessionId)}/${terminalId}/output`, [["after", after]]),
  "Invalid terminal output route"
)

export const terminalDecoders = {
  list: decoderFor(SessionTerminalsResponseSchema, "Invalid terminals response"),
  output: decoderFor(TerminalOutputResponseSchema, "Invalid terminal output response"),
  input: decoderFor(TerminalInputResponseSchema, "Invalid terminal input response"),
  action: decoderFor(TerminalActionResponseSchema, "Invalid terminal action response")
} as const

export const terminalRequests = {
  input: strictEncoderFor(TerminalInputRequestSchema, "Invalid terminal input request")
} as const

export const terminalRoutes = {
  list: routeFor(routeSegment(), terminalsPath, "Invalid terminals route"),
  item: (sessionId: string, terminalId: number, suffix: "" | "/stop" | "/input" = ""): string =>
    terminalItemRoute({ sessionId, terminalId, suffix }),
  output: (sessionId: string, terminalId: number, after: number): string =>
    terminalOutputRoute({ sessionId, terminalId, after })
} as const
