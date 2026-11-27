import { Schema } from "effect"

export const AGENT_MODE = { research: "research", code: "code", work: "work" } as const

export const AgentModeSchema = Schema.Literals(Object.values(AGENT_MODE))
export type AgentMode = typeof AgentModeSchema.Type

const IdentifierSchema = Schema.Trim.check(Schema.isMinLength(1))

export const PersistedChildAgentMetadataSchema = Schema.Struct({
  session_id: IdentifierSchema,
  session_ref: IdentifierSchema,
  run_id: IdentifierSchema,
  status: Schema.Literal("running"),
  mode: AgentModeSchema
})
export type PersistedChildAgentMetadata = typeof PersistedChildAgentMetadataSchema.Type
