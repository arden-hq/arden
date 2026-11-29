import { EVIDENCE_KIND } from "@arden-hq/protocol/spaces/work"
import { Schema } from "effect"

const LineText = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(2_000))

export const CONTRACT_LINE_KIND = {
  rule: "rule",
  criterion: "criterion",
  decision: "decision"
} as const
export const CONTRACT_CHANGE = { add: "add", retire: "retire" } as const
export const CONTRACT_LINE_LIMIT = 30
export const CRITERION_EVIDENCE_LIMIT = 2

export const ContractLineInputSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(CONTRACT_LINE_KIND.rule), text: LineText }),
  Schema.Struct({ kind: Schema.Literal(CONTRACT_LINE_KIND.criterion), text: LineText }),
  Schema.Struct({
    kind: Schema.Literal(CONTRACT_LINE_KIND.decision),
    text: LineText,
    rejected: Schema.optionalKey(LineText)
  })
])

export const ContractChangeSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(CONTRACT_CHANGE.add),
    line: ContractLineInputSchema,
    replaces: Schema.optionalKey(Schema.Int)
  }),
  Schema.Struct({ kind: Schema.Literal(CONTRACT_CHANGE.retire), line_id: Schema.Int })
])
export type ContractChange = typeof ContractChangeSchema.Type

const RecordedEvidenceSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(EVIDENCE_KIND.tool_call),
    tool_call_id: Schema.String,
    tool_name: Schema.String,
    exit_code: Schema.optionalKey(Schema.Int)
  }),
  Schema.Struct({
    kind: Schema.Literal(EVIDENCE_KIND.file),
    path: Schema.String,
    size: Schema.Int,
    modified_at: Schema.String
  }),
  Schema.Struct({
    kind: Schema.Literal(EVIDENCE_KIND.attachment),
    attachment_id: Schema.Int,
    name: Schema.String
  }),
  Schema.Struct({
    kind: Schema.Literal(EVIDENCE_KIND.url),
    url: Schema.String,
    tool_call_id: Schema.String
  })
])
export type RecordedEvidence = typeof RecordedEvidenceSchema.Type

export const CriterionEvidenceSchema = Schema.Struct({
  evidence: RecordedEvidenceSchema,
  recorded_at: Schema.String
})
type CriterionEvidence = typeof CriterionEvidenceSchema.Type

type LineBase = { readonly lineId: number; readonly text: string; readonly sourceMessageId: string }
export type ContractLine =
  | (LineBase & { readonly kind: "rule" })
  | (LineBase & { readonly kind: "criterion"; readonly evidence: ReadonlyArray<CriterionEvidence> })
  | (LineBase & { readonly kind: "decision"; readonly rejected: string | undefined })

export interface TaskContract {
  readonly lines: ReadonlyArray<ContractLine>
  readonly pending: ReadonlyArray<{ readonly questionId: string; readonly change: ContractChange }>
}

export interface ContractProposalRecord {
  readonly itemId: string
  readonly change: ContractChange
}

export const EvidenceInputSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(EVIDENCE_KIND.tool_call).annotate({
      description:
        "A tool call of this Task's runs, by its tool_call_id: its recorded result must have succeeded. A command (exec_command, or write_stdin once it exited) counts only with exit code 0."
    }),
    tool_call_id: Schema.NonEmptyString.check(Schema.isMaxLength(256))
  }),
  Schema.Struct({
    kind: Schema.Literal(EVIDENCE_KIND.file).annotate({ description: "A file that exists now." }),
    path: Schema.NonEmptyString.check(Schema.isMaxLength(4_096)).annotate({
      description: "Absolute path."
    })
  }),
  Schema.Struct({
    kind: Schema.Literal(EVIDENCE_KIND.attachment).annotate({
      description: "A result saved in this Task (task_save_result)."
    }),
    name: Schema.NonEmptyString.check(Schema.isMaxLength(255)).annotate({
      description:
        "Name of the saved file, or its ref when several saved files share the name (task_save_result and the Task's saved files show it)."
    })
  }),
  Schema.Struct({
    kind: Schema.Literal(EVIDENCE_KIND.url).annotate({
      description: "A link one of this Task's runs fetched with web_fetch."
    }),
    url: Schema.NonEmptyString.check(Schema.isMaxLength(4_096))
  })
])
export type EvidenceInput = typeof EvidenceInputSchema.Type

export interface CriterionMet {
  readonly lineId: number
  readonly evidence: RecordedEvidence
  readonly unmet: number
}

export const contractChangeWords = (change: ContractChange): string =>
  change.kind === CONTRACT_CHANGE.add
    ? `add ${change.line.kind} ${JSON.stringify(change.line.text)}${change.replaces === undefined ? "" : `, replacing L${change.replaces}`}`
    : `remove L${change.line_id}`

export const evidenceWords = (e: RecordedEvidence): string => {
  switch (e.kind) {
    case EVIDENCE_KIND.tool_call:
      return `${e.tool_name} call ${e.tool_call_id}${e.exit_code === undefined ? "" : `, exit code ${e.exit_code}`}`
    case EVIDENCE_KIND.file:
      return `file ${e.path} (${e.size} bytes, modified ${e.modified_at})`
    case EVIDENCE_KIND.attachment:
      return `saved result ${JSON.stringify(e.name)}`
    case EVIDENCE_KIND.url:
      return `${e.url}, fetched by call ${e.tool_call_id}`
  }
}
