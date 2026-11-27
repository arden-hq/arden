export { BROWSER_SCOPE } from "./schema.js"
import type { BrowserScopeSchema, BrowserScopeInputSchema } from "./schema.js"

export type BrowserScope = typeof BrowserScopeSchema.Type
export type BrowserScopeInput = typeof BrowserScopeInputSchema.Type
export interface BrowserScopeSnapshot {
  readonly revision: number
  readonly scope: BrowserScope
  readonly sessionIds: readonly string[]
}
