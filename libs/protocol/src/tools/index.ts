import { projectedDecoderFor } from "../common/boundary.js"
import { ToolCatalogResponseSchema, toToolCatalogResponse } from "./schema.js"

export * from "./display.js"
export * from "./schema.js"

export const toolDecoders = {
  catalog: projectedDecoderFor(
    ToolCatalogResponseSchema,
    toToolCatalogResponse,
    "Invalid tool catalog"
  )
} as const

export const toolRoutes = {
  catalog: "/tools"
}
