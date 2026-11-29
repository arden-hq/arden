import { Effect, Schema } from "effect"
import { strict } from "../common/boundary.js"
import { IsoDateTimeStringSchema } from "../common/schema.js"

export const PLAN_STOP = { unlimited: "unlimited", at: "at" } as const
export const TOKEN_CAP = { uncapped: "uncapped", capped: "capped" } as const
export const KEEP_GOING = { off: "off", until: "until" } as const
export const LIMIT_SETTINGS_CHANGE = {
  ardenLimit: "arden_limit",
  backgroundLimit: "background_limit",
  keepGoing: "keep_going",
  automationLimit: "automation_limit"
} as const

const PercentSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(10),
  Schema.isLessThanOrEqualTo(100)
)
const TokensSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(10_000),
  Schema.isLessThanOrEqualTo(100_000_000)
)
const AutomationIdSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(200))

const PlanStopSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(PLAN_STOP.unlimited) }),
  Schema.Struct({ kind: Schema.Literal(PLAN_STOP.at), percent: PercentSchema })
])

const TokenCapSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TOKEN_CAP.uncapped) }),
  Schema.Struct({ kind: Schema.Literal(TOKEN_CAP.capped), tokens: TokensSchema })
])

const KeepGoingSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(KEEP_GOING.off) }),
  Schema.Struct({ kind: Schema.Literal(KEEP_GOING.until), until: IsoDateTimeStringSchema })
])

const AutomationLimitSchema = Schema.Struct({ pause: PlanStopSchema, cap: TokenCapSchema })

export const LimitSettingsSchema = Schema.Struct({
  ardenLimit: PlanStopSchema,
  backgroundLimit: PlanStopSchema,
  keepGoing: KeepGoingSchema,
  automationLimits: Schema.Record(Schema.String, AutomationLimitSchema)
})

export type PlanStop = typeof PlanStopSchema.Type
export type TokenCap = typeof TokenCapSchema.Type
export type KeepGoing = typeof KeepGoingSchema.Type
export type AutomationLimit = typeof AutomationLimitSchema.Type

export const LimitSettingsWireSchema = Schema.Struct({
  arden_limit: PlanStopSchema,
  background_limit: PlanStopSchema,
  keep_going: KeepGoingSchema,
  automation_limits: Schema.Record(Schema.String, AutomationLimitSchema)
})

export type LimitSettingsWire = typeof LimitSettingsWireSchema.Type

const LimitSettingsChangeSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(LIMIT_SETTINGS_CHANGE.ardenLimit), value: PlanStopSchema }),
  Schema.Struct({
    kind: Schema.Literal(LIMIT_SETTINGS_CHANGE.backgroundLimit),
    value: PlanStopSchema
  }),
  Schema.Struct({ kind: Schema.Literal(LIMIT_SETTINGS_CHANGE.keepGoing), value: KeepGoingSchema }),
  Schema.Struct({
    kind: Schema.Literal(LIMIT_SETTINGS_CHANGE.automationLimit),
    automation: AutomationIdSchema,
    value: AutomationLimitSchema
  })
])

export const LimitSettingsPatchRequestSchema = Schema.Struct({
  changes: Schema.NonEmptyArray(LimitSettingsChangeSchema)
})

export type LimitSettings = typeof LimitSettingsSchema.Type
export type LimitSettingsChange = typeof LimitSettingsChangeSchema.Type
export type LimitSettingsPatch = ReadonlyArray<LimitSettingsChange>

export const DEFAULT_LIMIT_SETTINGS: LimitSettings = Object.freeze({
  ardenLimit: { kind: PLAN_STOP.at, percent: 90 },
  backgroundLimit: { kind: PLAN_STOP.at, percent: 70 },
  keepGoing: { kind: KEEP_GOING.off },
  automationLimits: {}
})

export const effectiveBackgroundLimitOf = (
  ardenLimit: PlanStop,
  backgroundLimit: PlanStop
): PlanStop => {
  if (ardenLimit.kind === PLAN_STOP.unlimited) return backgroundLimit
  if (backgroundLimit.kind === PLAN_STOP.unlimited) return ardenLimit
  return backgroundLimit.percent <= ardenLimit.percent ? backgroundLimit : ardenLimit
}

export const effectiveBackgroundLimit = (settings: LimitSettings): PlanStop =>
  effectiveBackgroundLimitOf(settings.ardenLimit, settings.backgroundLimit)

export const effectiveBackgroundLimitWire = (settings: LimitSettingsWire): PlanStop =>
  effectiveBackgroundLimitOf(settings.arden_limit, settings.background_limit)

const isUnlimited = (limit: AutomationLimit): boolean =>
  limit.pause.kind === PLAN_STOP.unlimited && limit.cap.kind === TOKEN_CAP.uncapped

const applyLimitChange = (settings: LimitSettings, change: LimitSettingsChange): LimitSettings => {
  switch (change.kind) {
    case LIMIT_SETTINGS_CHANGE.ardenLimit:
      return { ...settings, ardenLimit: change.value }
    case LIMIT_SETTINGS_CHANGE.backgroundLimit:
      return { ...settings, backgroundLimit: change.value }
    case LIMIT_SETTINGS_CHANGE.keepGoing:
      return { ...settings, keepGoing: change.value }
    case LIMIT_SETTINGS_CHANGE.automationLimit: {
      const { [change.automation]: _previous, ...others } = settings.automationLimits
      return {
        ...settings,
        automationLimits: isUnlimited(change.value)
          ? others
          : { ...others, [change.automation]: change.value }
      }
    }
  }
}

export const applyLimitSettingsPatch = (
  settings: LimitSettings,
  patch: LimitSettingsPatch
): LimitSettings => patch.reduce(applyLimitChange, settings)

export const limitSettingsResponse = (settings: LimitSettings): LimitSettingsWire => ({
  arden_limit: settings.ardenLimit,
  background_limit: settings.backgroundLimit,
  keep_going: settings.keepGoing,
  automation_limits: settings.automationLimits
})

export const decodeLimitSettingsPatchRequestEffect = (
  value: unknown
): Effect.Effect<LimitSettingsPatch, Schema.SchemaError, never> =>
  Schema.decodeUnknownEffect(LimitSettingsPatchRequestSchema)(value, strict).pipe(
    Effect.map((patch) => patch.changes)
  )
