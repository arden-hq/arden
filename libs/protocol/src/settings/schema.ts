import { Effect, Schema } from "effect"
import { strict } from "../common/boundary.js"

export const INTELLIGENCE_SETTINGS_CHANGE = {
  assistantName: "assistant_name",
  maxAgentDepth: "max_agent_depth",
  maxConcurrentAgents: "max_concurrent_agents",
  maxConcurrentWorkers: "max_concurrent_workers"
} as const

const MaxAgentDepthSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(3)
)
const MaxConcurrentAgentsSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(10)
)
const MaxConcurrentWorkersSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(32)
)
const AssistantNameSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(40),
  Schema.makeFilter((name) => (/[\r\n]/u.test(name) ? "must be a single line" : undefined))
)

export const IntelligenceSettingsSchema = Schema.Struct({
  assistantName: AssistantNameSchema,
  maxAgentDepth: MaxAgentDepthSchema,
  maxConcurrentAgents: MaxConcurrentAgentsSchema,
  maxConcurrentWorkers: MaxConcurrentWorkersSchema
})

export const IntelligenceSettingsWireSchema = Schema.Struct({
  assistant_name: AssistantNameSchema,
  max_agent_depth: MaxAgentDepthSchema,
  max_concurrent_agents: MaxConcurrentAgentsSchema,
  max_concurrent_workers: MaxConcurrentWorkersSchema
})

export type IntelligenceSettingsWire = typeof IntelligenceSettingsWireSchema.Type

const IntelligenceSettingsChangeSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(INTELLIGENCE_SETTINGS_CHANGE.assistantName),
    value: AssistantNameSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(INTELLIGENCE_SETTINGS_CHANGE.maxAgentDepth),
    value: MaxAgentDepthSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(INTELLIGENCE_SETTINGS_CHANGE.maxConcurrentAgents),
    value: MaxConcurrentAgentsSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(INTELLIGENCE_SETTINGS_CHANGE.maxConcurrentWorkers),
    value: MaxConcurrentWorkersSchema
  })
])

export const IntelligenceSettingsPatchRequestSchema = Schema.Struct({
  changes: Schema.NonEmptyArray(IntelligenceSettingsChangeSchema)
})

export type IntelligenceSettings = typeof IntelligenceSettingsSchema.Type
export type IntelligenceSettingsChange = typeof IntelligenceSettingsChangeSchema.Type
export type IntelligenceSettingsPatch = ReadonlyArray<IntelligenceSettingsChange>

const applyIntelligenceChange = (
  settings: IntelligenceSettings,
  change: IntelligenceSettingsChange
): IntelligenceSettings => {
  switch (change.kind) {
    case INTELLIGENCE_SETTINGS_CHANGE.assistantName:
      return { ...settings, assistantName: change.value }
    case INTELLIGENCE_SETTINGS_CHANGE.maxAgentDepth:
      return { ...settings, maxAgentDepth: change.value }
    case INTELLIGENCE_SETTINGS_CHANGE.maxConcurrentAgents:
      return { ...settings, maxConcurrentAgents: change.value }
    case INTELLIGENCE_SETTINGS_CHANGE.maxConcurrentWorkers:
      return { ...settings, maxConcurrentWorkers: change.value }
  }
}

export const applyIntelligenceSettingsPatch = (
  settings: IntelligenceSettings,
  patch: IntelligenceSettingsPatch
): IntelligenceSettings => patch.reduce(applyIntelligenceChange, settings)

export const DEFAULT_INTELLIGENCE_SETTINGS: IntelligenceSettings = Object.freeze({
  assistantName: "Arden",
  maxAgentDepth: 3,
  maxConcurrentAgents: 4,
  maxConcurrentWorkers: 4
})

export const decodeIntelligenceSettingsPatchRequestEffect = (
  value: unknown
): Effect.Effect<IntelligenceSettingsPatch, Schema.SchemaError, never> =>
  Schema.decodeUnknownEffect(IntelligenceSettingsPatchRequestSchema)(value, strict).pipe(
    Effect.map((patch) => patch.changes)
  )
