import { decoderFor } from "../common/boundary.js"
import { MobileConversationSchema, MobileHomeSchema, MobileSpacesSchema } from "./schema.js"

export * from "./schema.js"

export const mobileDecoders = {
  home: decoderFor(MobileHomeSchema, "Invalid phone home"),
  conversation: decoderFor(MobileConversationSchema, "Invalid phone conversation"),
  spaces: decoderFor(MobileSpacesSchema, "Invalid phone Spaces")
} as const

export const mobileRoutes = {
  home: "/mobile/home",
  spaces: "/mobile/spaces",
  conversation: (sessionId: string, before?: string): string =>
    `/mobile/sessions/${encodeURIComponent(sessionId)}/conversation${
      before === undefined ? "" : `?before=${encodeURIComponent(before)}`
    }`
} as const
