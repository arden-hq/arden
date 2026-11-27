import { Schema } from "effect"

export const BROWSER_PROCEDURE_STATUS = {
  candidate: "candidate",
  accepted: "accepted",
  suspended: "suspended",
  disabled: "disabled"
} as const

export const BROWSER_PROCEDURE_JOB_STATUS = {
  pending: "pending",
  running: "running",
  failed: "failed"
} as const

export type BrowserProcedureStatus =
  (typeof BROWSER_PROCEDURE_STATUS)[keyof typeof BROWSER_PROCEDURE_STATUS]

export interface BrowserProcedureSummary {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly origin: string
  readonly profile_ref: string
  readonly status: BrowserProcedureStatus
  readonly revision: number
  readonly success_count: number
  readonly failure_count: number
  readonly updated_at: string
}

export interface BrowserProcedureDetail extends BrowserProcedureSummary {
  readonly code: string
  readonly input_contract: string
  readonly output_contract: string
  readonly applicability: string
  readonly verification: string
  readonly evidence_count: number
}

export const BrowserProcedureJobSchema = Schema.Union([
  Schema.Struct({
    id: Schema.String,
    status: Schema.Union([
      Schema.Literal(BROWSER_PROCEDURE_JOB_STATUS.pending),
      Schema.Literal(BROWSER_PROCEDURE_JOB_STATUS.running)
    ])
  }),
  Schema.Struct({
    id: Schema.String,
    status: Schema.Literal(BROWSER_PROCEDURE_JOB_STATUS.failed),
    error: Schema.String
  })
])

export type BrowserProcedureJob = typeof BrowserProcedureJobSchema.Type

export interface BrowserProcedureList {
  readonly enabled: boolean
  readonly procedures: readonly BrowserProcedureSummary[]
  readonly jobs: readonly BrowserProcedureJob[]
}

export const BrowserProcedureEnabledSchema = Schema.Struct({ enabled: Schema.Boolean })
