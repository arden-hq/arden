import { Context, Effect, Layer, Schema } from "effect"
import {
  StructuredCompletion,
  type StructuredCompletionError
} from "../models/structured-completion.js"
import type { TaskWriteProof } from "../persistence/work/completion-write.js"
import {
  TASK_DONE_RECEIPT,
  type TaskDoneDossier,
  type TaskDoneReceipt
} from "../persistence/work/task-done.js"
import { CRITIC_ROLE, criticUser, runCritic, type CriticSection } from "./service.js"

export const TASK_DONE_VERDICT = { met: "met", unmet: "unmet", uncertain: "uncertain" } as const

const verdictSchemaFor = (criterionIds: ReadonlyArray<string>) =>
  Schema.Struct({
    verdict: Schema.Literals(Object.values(TASK_DONE_VERDICT)),
    gap: Schema.NullOr(Schema.String.check(Schema.isMaxLength(600))),
    checkedCriteria:
      criterionIds.length === 0
        ? Schema.Array(Schema.String)
        : Schema.Array(Schema.Literals(criterionIds))
  })

const TaskDoneVerdictSchema = verdictSchemaFor([])

export type TaskDoneVerdict = typeof TaskDoneVerdictSchema.Type

const SYSTEM = `You check whether a Task is really done before it closes. You get the Task, its done-when criteria, and the evidence its run recorded. Judge each criterion against the evidence alone.

- met: every criterion has evidence that shows the outcome happened.
- unmet: at least one criterion has no evidence or contrary evidence. Name the first missing outcome in gap, as one short instruction to the worker.
- uncertain: the evidence might show the outcome but does not prove it, for example an outside effect with no confirmed result. Say in gap what evidence or confirmation would settle it.

A saved file, a draft, or a report is never proof that something was sent, published, booked or changed outside Arden. A criterion that asks for that needs a confirmed write. A criterion that asks for a report or a file is met by that saved file. Do not ask for more than the criteria ask. List in checkedCriteria the criteria you checked, by their L number. gap is null when the verdict is met.`

const PROOF_WORDS: Record<TaskWriteProof, string> = {
  applied: "a confirmed write",
  unchanged:
    "read evidence, not a write: it found its target already in that state and changed nothing",
  unproven: "not a confirmed write (a read, a failed or unconfirmed write, or an unfinished call)"
}

const receiptLine = (receipt: TaskDoneReceipt): string => {
  switch (receipt.kind) {
    case TASK_DONE_RECEIPT.savedFile:
      return [
        `- Saved file ${JSON.stringify(receipt.name)} for "${receipt.requirement}". This is a saved draft or report, not proof of anything done outside Arden.`,
        ...(receipt.excerpt === undefined ? [] : [`  Start of the file:\n  ${receipt.excerpt}`])
      ].join("\n")
    case TASK_DONE_RECEIPT.call: {
      const proof = PROOF_WORDS[receipt.proof]
      const draft = receipt.draft ? " It made a draft, which is not proof of publication." : ""
      return `- Tool call ${receipt.toolName} (${receipt.toolCallId}) for "${receipt.requirement}": ${proof}.${draft}\n  Arguments: ${receipt.args}\n  Result: ${receipt.result}`
    }
    case TASK_DONE_RECEIPT.missing:
      return `- ${receipt.cited} for "${receipt.requirement}": no such record exists.`
  }
}

const sectionsOf = (input: {
  readonly dossier: TaskDoneDossier
  readonly result: string
}): ReadonlyArray<CriticSection> => [
  {
    heading: "Done-when criteria",
    body: input.dossier.criteria
      .map((criterion) => `- L${criterion.lineId}: ${criterion.text}`)
      .join("\n"),
    trust: "trusted"
  },
  ...(input.dossier.rules.length === 0
    ? []
    : [
        {
          heading: "Rules",
          body: input.dossier.rules.map((rule) => `- ${rule}`).join("\n"),
          trust: "trusted" as const
        }
      ]),
  {
    heading: "Task",
    body: [input.dossier.text, input.dossier.body]
      .filter((part) => part !== undefined)
      .join("\n\n"),
    trust: "untrusted"
  },
  {
    heading: "Evidence recorded for each criterion",
    body: input.dossier.criteria
      .map((criterion) =>
        [
          `L${criterion.lineId}:`,
          ...(criterion.receipts.length === 0
            ? ["- nothing recorded"]
            : criterion.receipts.map(receiptLine))
        ].join("\n")
      )
      .join("\n\n"),
    trust: "untrusted"
  },
  {
    heading: "Evidence the run cites to finish it",
    body: input.dossier.cited.map(receiptLine).join("\n"),
    trust: "untrusted"
  },
  { heading: "What the run says came out of it", body: input.result, trust: "untrusted" }
]

export class TaskDoneCritic extends Context.Service<
  TaskDoneCritic,
  {
    readonly review: (input: {
      readonly dossier: TaskDoneDossier
      readonly result: string
      readonly sessionId: string
      readonly signal: AbortSignal
    }) => Effect.Effect<TaskDoneVerdict, StructuredCompletionError>
  }
>()("@arden-hq/server/critic/TaskDoneCritic") {
  static readonly layer: Layer.Layer<TaskDoneCritic, never, StructuredCompletion> = Layer.effect(
    TaskDoneCritic,
    Effect.gen(function* () {
      const structured = yield* StructuredCompletion
      return TaskDoneCritic.of({
        review: (input) => {
          const criterionIds = input.dossier.criteria.map((criterion) => `L${criterion.lineId}`)
          return runCritic(structured, {
            critic: CRITIC_ROLE.taskDone,
            role: "helper",
            usage: { kind: "claim_check", owner: { type: "session", sessionId: input.sessionId } },
            system: SYSTEM,
            user: criticUser(sectionsOf(input)),
            output: verdictSchemaFor(criterionIds),
            outputName: "task_done_check",
            maxOutputTokens: 500,
            maxReasoningEffort: "low",
            signal: input.signal
          })
        }
      })
    })
  )
}
