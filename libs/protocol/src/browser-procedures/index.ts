import { decoderFor, strictEncoderFor } from "../common/boundary.js"
import {
  BrowserProcedureDetailSchema,
  BrowserProcedureEnabledSchema,
  BrowserProcedureListSchema,
  BrowserProcedureReceiptSchema
} from "./schema.js"

export * from "./schema.js"

export const browserProcedureDecoders = {
  list: decoderFor(BrowserProcedureListSchema, "Invalid browser procedure list"),
  detail: decoderFor(BrowserProcedureDetailSchema, "Invalid browser procedure"),
  receipt: decoderFor(BrowserProcedureReceiptSchema, "Invalid browser procedure receipt")
} as const

export const browserProcedureRequests = {
  setEnabled: strictEncoderFor(BrowserProcedureEnabledSchema, "Invalid browser procedure setting")
}

export const browserProcedureRoutes = {
  list: "/browser-procedures",
  settings: "/browser-procedures/settings",
  detail: (id: string): string => `/browser-procedures/${encodeURIComponent(id)}`,
  procedure: (id: string): string => `/browser-procedures/${encodeURIComponent(id)}`
}
