import { projectedDecoderFor } from "../common/boundary.js"
import { HealthResponseSchema, toHealthStatus } from "./schema.js"

export { HEALTH_STATUS_VALUE, type HealthStatus, type HealthStatusValue } from "./schema.js"

export const healthDecoders = {
  status: projectedDecoderFor(HealthResponseSchema, toHealthStatus, "Invalid health response")
} as const

export const healthRoutes = {
  status: "/health"
}
