import { Schema } from "effect"

export const HEALTH_STATUS_VALUE = { ok: "ok", unavailable: "unavailable" } as const
export type HealthStatusValue = (typeof HEALTH_STATUS_VALUE)[keyof typeof HEALTH_STATUS_VALUE]

export const HealthResponseSchema = Schema.Struct({
  status: Schema.Literals(Object.values(HEALTH_STATUS_VALUE)),
  version: Schema.String,
  has_providers: Schema.Boolean
})

export type HealthStatus = {
  readonly status: HealthStatusValue
  readonly version: string
  readonly hasProviders: boolean
}

export const toHealthStatus = (health: typeof HealthResponseSchema.Type): HealthStatus => ({
  status: health.status,
  version: health.version,
  hasProviders: health.has_providers
})
