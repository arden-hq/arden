import { Schema } from "effect"

export const ResearchClaimStatusSchema = Schema.Literals([
  "open",
  "supported",
  "contradicted",
  "mixed",
  "insufficient",
  "stale"
] as const)

export type ResearchClaimStatus = (typeof ResearchClaimStatusSchema)["Type"]

export interface ResearchClaim {
  readonly claimRef: string
  readonly statement: string
  readonly qualifiers: ReadonlyArray<string>
  readonly asOf: string | null
  readonly status: ResearchClaimStatus
  readonly createdAt: string
  readonly updatedAt: string
}

export interface ResearchSourceSnapshot {
  readonly snapshotRef: string
  readonly locator: string
  readonly title: string
  readonly rawHash: string
  readonly canonicalHash: string
  readonly renderer: "plain-text-v1"
  readonly retrievedAt: string
  readonly publishedAt: string | null
  readonly bytes: number
  readonly characters: number
}

type ResearchEvidenceRelation = "supports" | "contradicts" | "qualifies"
type ResearchCheckVerdict = ResearchEvidenceRelation | "irrelevant"

export interface ResearchEvidence {
  readonly evidenceRef: string
  readonly claimRef: string
  readonly snapshotRef: string
  readonly relation: ResearchEvidenceRelation
  readonly start: number
  readonly end: number
  readonly excerpt: string
  readonly note: string | null
  readonly createdAt: string
}

export interface ResearchCheck {
  readonly checkRef: string
  readonly claimRef: string
  readonly snapshotRef: string
  readonly evidenceRefs: ReadonlyArray<string>
  readonly verdict: ResearchCheckVerdict
  readonly rationale: string
  readonly verifierInputHash: string
  readonly checkedAt: string
}
