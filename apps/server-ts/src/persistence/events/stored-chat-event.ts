import type { ChatProjectionEvent } from "@arden-hq/protocol"
import { ChatProjectionEventSchema } from "@arden-hq/protocol/effect/chat"
import { type Effect, Schema } from "effect"

export const decodeStoredChatEvent = (
  data: unknown
): Effect.Effect<ChatProjectionEvent, Schema.SchemaError> =>
  Schema.decodeUnknownEffect(ChatProjectionEventSchema)(data)
