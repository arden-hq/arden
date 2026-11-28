import { Schema } from "effect"

export const CAPABILITY_CANDIDATE = { mcpPreset: "mcp_preset", mcpCustom: "mcp_custom" } as const

export const CapabilityCandidateSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(CAPABILITY_CANDIDATE.mcpPreset),
    id: Schema.String,
    title: Schema.String,
    description: Schema.String,
    setup_url: Schema.Union([Schema.String, Schema.Null])
  }),
  Schema.Struct({
    kind: Schema.Literal(CAPABILITY_CANDIDATE.mcpCustom),
    id: Schema.String,
    title: Schema.String,
    url: Schema.String,
    auth: Schema.Literals(["oauth", "none", "headers"] as const)
  })
])
export type CapabilityCandidate = typeof CapabilityCandidateSchema.Type

export const CapabilityProposalSchema = Schema.Struct({
  need: Schema.String,
  candidates: Schema.Array(CapabilityCandidateSchema)
})
export type CapabilityProposal = typeof CapabilityProposalSchema.Type
