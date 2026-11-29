import type { Schema } from "effect"
import type {
  ResearchCheck,
  ResearchClaim,
  ResearchEvidence,
  ResearchSourceSnapshot
} from "./model.js"

export interface ResearchMutationReceipt {
  readonly revision: number
  readonly changed: boolean
  readonly result: Readonly<Record<string, Schema.Json>>
}

export interface ResearchVerifierItem {
  readonly claim: ResearchClaim
  readonly snapshot: ResearchSourceSnapshot
  readonly evidence: Pick<ResearchEvidence, "evidenceRef" | "start" | "end" | "excerpt">
}

export interface ResearchReviewPage {
  readonly revision: number
  readonly claims: ReadonlyArray<
    ResearchClaim & {
      readonly evidence: ReadonlyArray<ResearchEvidence>
      readonly checks: ReadonlyArray<ResearchCheck>
    }
  >
  readonly nextCursor: string | null
}

export const canonicalResearchText = (value: string): string =>
  value.normalize("NFC").replaceAll("\r\n", "\n").replaceAll("\r", "\n")
