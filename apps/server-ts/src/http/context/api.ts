import {
  ContextCompactionRequestSchema,
  ContextCompactionResponseSchema
} from "@arden-hq/protocol/effect/context"
import { HttpApiEndpoint, HttpApiError, HttpApiGroup } from "effect/unstable/httpapi"
import { storeErrors } from "../errors.js"

export class ContextApi extends HttpApiGroup.make("context", { topLevel: true }).add(
  HttpApiEndpoint.post("compact", "/compact", {
    payload: ContextCompactionRequestSchema,
    success: ContextCompactionResponseSchema,
    error: [HttpApiError.BadRequestNoContent, ...storeErrors]
  })
) {}
