import { decoderFor } from "../common/boundary.js"
import { BrowserScopeSnapshotSchema } from "./schema.js"
import type { BrowserScopeSchema, BrowserScopeInputSchema } from "./schema.js"

export { BROWSER_SCOPE } from "./schema.js"

export type BrowserScope = typeof BrowserScopeSchema.Type
export type BrowserScopeInput = typeof BrowserScopeInputSchema.Type
export type BrowserScopeSnapshot = typeof BrowserScopeSnapshotSchema.Type

export const browserScopeDecoders = {
  snapshot: decoderFor(BrowserScopeSnapshotSchema, "Invalid browser scope")
} as const

export const browserScopeRoutes = { scope: "/browser/scope" }
