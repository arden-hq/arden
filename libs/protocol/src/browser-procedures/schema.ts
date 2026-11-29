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

export const BrowserProcedureSummarySchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  origin: Schema.String,
  profile_ref: Schema.String,
  status: Schema.Literals(Object.values(BROWSER_PROCEDURE_STATUS)),
  revision: Schema.Number,
  success_count: Schema.Number,
  failure_count: Schema.Number,
  updated_at: Schema.String
})

export const BrowserProcedureDetailSchema = Schema.Struct({
  ...BrowserProcedureSummarySchema.fields,
  code: Schema.String,
  input_contract: Schema.String,
  output_contract: Schema.String,
  applicability: Schema.String,
  verification: Schema.String,
  evidence_count: Schema.Number
})

export type BrowserProcedureSummary = typeof BrowserProcedureSummarySchema.Type
export type BrowserProcedureDetail = typeof BrowserProcedureDetailSchema.Type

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

export const BrowserProcedureListSchema = Schema.Struct({
  enabled: Schema.Boolean,
  procedures: Schema.Array(BrowserProcedureSummarySchema),
  jobs: Schema.Array(BrowserProcedureJobSchema)
})

export type BrowserProcedureList = typeof BrowserProcedureListSchema.Type

export const BrowserProcedureReceiptSchema = Schema.Struct({ ok: Schema.Literal(true) })

export const BrowserProcedureEnabledSchema = Schema.Struct({ enabled: Schema.Boolean })
