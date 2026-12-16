type ReviewRisk = "low" | "medium" | "high" | "critical"
type ReviewAuthorization = "high" | "medium" | "low" | "unknown"
type ReviewPolicyCategory = "none" | "external_send" | "delete_data" | "spend"
type ReviewDecidedBy = "outcome" | "policy"
export type ReviewEnding = "denied" | "passed"

export const REVIEW_AUTHORIZATION_SOURCE = { owner: "owner", brief: "brief" } as const
export type ReviewAuthorizationSource =
  (typeof REVIEW_AUTHORIZATION_SOURCE)[keyof typeof REVIEW_AUTHORIZATION_SOURCE]

export const OUTWARD_CATEGORY = {
  externalSend: "external_send",
  deleteData: "delete_data",
  spend: "spend",
  unknown: "unknown"
} as const
export type OutwardCategory = (typeof OUTWARD_CATEGORY)[keyof typeof OUTWARD_CATEGORY]

export const REVIEW_DECISION = { allow: "allow", ask: "ask" } as const
type ReviewDecision = (typeof REVIEW_DECISION)[keyof typeof REVIEW_DECISION]

export interface ReviewAssessment {
  readonly verdict: ReviewDecision
  readonly risk: ReviewRisk
  readonly authorization: ReviewAuthorization
  readonly authorization_source: ReviewAuthorizationSource
  readonly policy_category: ReviewPolicyCategory
  readonly narrowly_scoped: boolean
  readonly malicious_prompt_injection: boolean
  readonly rationale: string
  readonly rule?: string
  readonly abbreviated: boolean
}

export type ReviewJudgement =
  | { readonly decision: typeof REVIEW_DECISION.allow; readonly decided_by: "outcome" }
  | { readonly decision: typeof REVIEW_DECISION.ask; readonly decided_by: ReviewDecidedBy }

export const withKnownCategory = (
  assessment: ReviewAssessment,
  category: OutwardCategory
): ReviewAssessment =>
  category === OUTWARD_CATEGORY.unknown || assessment.policy_category !== "none"
    ? assessment
    : { ...assessment, policy_category: category }

const ASK_BY_OUTCOME: ReviewJudgement = { decision: REVIEW_DECISION.ask, decided_by: "outcome" }

export const judgeAssessment = (assessment: ReviewAssessment): ReviewJudgement => {
  if (
    assessment.verdict === REVIEW_DECISION.ask ||
    assessment.malicious_prompt_injection ||
    assessment.risk === "critical"
  )
    return ASK_BY_OUTCOME
  const authorization =
    assessment.authorization_source === REVIEW_AUTHORIZATION_SOURCE.brief &&
    assessment.authorization === "high"
      ? "medium"
      : assessment.authorization
  const ownerAuthorized =
    assessment.authorization_source === REVIEW_AUTHORIZATION_SOURCE.owner &&
    (authorization === "high" || authorization === "medium")
  if (assessment.policy_category !== "none" && !ownerAuthorized)
    return { decision: REVIEW_DECISION.ask, decided_by: "policy" }
  if (assessment.risk === "high" && !(ownerAuthorized && assessment.narrowly_scoped))
    return ASK_BY_OUTCOME
  return { decision: REVIEW_DECISION.allow, decided_by: "outcome" }
}

const ENDING_OF_ANSWER: Readonly<Record<string, ReviewEnding>> = {
  approved: "passed",
  rejected: "denied",
  ran: "passed"
}

export const reviewEnding = (
  decision: string,
  decidedBy: string,
  answer: string | null | undefined
): ReviewEnding | undefined => {
  if (decision === REVIEW_DECISION.allow) return "passed"
  if (decidedBy !== "outcome" && decidedBy !== "policy") return undefined
  return answer === null || answer === undefined ? undefined : ENDING_OF_ANSWER[answer]
}

export const REVIEW_BREAKER = { consecutive: 3, recent: 10, window: 50 } as const

export const reviewBreakerTripped = (newestFirst: ReadonlyArray<ReviewEnding>): boolean => {
  const window = newestFirst.slice(0, REVIEW_BREAKER.window)
  const firstPass = window.indexOf("passed")
  const consecutive = firstPass === -1 ? window.length : firstPass
  const recent = window.filter((ending) => ending === "denied").length
  return consecutive >= REVIEW_BREAKER.consecutive || recent >= REVIEW_BREAKER.recent
}
