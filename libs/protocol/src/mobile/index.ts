import { decoderFor } from "../common/boundary.js"
import { MobileSpacesSchema } from "./schema.js"

export * from "./schema.js"

export const mobileDecoders = {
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
