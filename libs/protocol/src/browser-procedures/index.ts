import { strictEncoderFor } from "../common/boundary.js"
import { BrowserProcedureEnabledSchema } from "./schema.js"

export * from "./schema.js"

export const browserProcedureRequests = {
  setEnabled: strictEncoderFor(BrowserProcedureEnabledSchema, "Invalid browser procedure setting")
}

export const browserProcedureRoutes = {
  list: "/browser-procedures",
  settings: "/browser-procedures/settings",
  detail: (id: string): string => `/browser-procedures/${encodeURIComponent(id)}`,
  procedure: (id: string): string => `/browser-procedures/${encodeURIComponent(id)}`
}
