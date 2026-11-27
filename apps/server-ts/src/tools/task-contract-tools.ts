import type { ToolContext } from "@arden-hq/loop"
import { Effect, Schema } from "effect"
import { ACTOR } from "../execution/authority.js"
import { STORE_REASON } from "../persistence/errors.js"
import type { StoredRunQuestionContent } from "../persistence/runs/stored-question.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { SpaceStore } from "../persistence/spaces/store.js"
import {
  CONTRACT_CHANGE,
  CONTRACT_LINE_KIND,
  ContractLineInputSchema,
  EvidenceInputSchema,
  evidenceWords,
  type ContractChange,
  type ContractLine,
  type TaskContract
} from "../persistence/work/contract.js"
import { WorkStore, WorkStoreError } from "../persistence/work/store.js"
import { questionData } from "./ask-user-input.js"
import { appliedReceipt, inChatTarget } from "./call-receipt.js"
import { defineServerTool, type ServerTool } from "./define.js"
import type { ServerRunContext } from "./run-context.js"
import {
  applyWork,
  OptionalSpaceIdSchema,
  readTaskAt,
  runWork,
  taskWriteMetadata,
  workFailure,
  type TaskToolServices
} from "./task-tools.js"
import { toolFailure, toolFault, toolRefusal } from "./tool-failure.js"
import { optDesc, optInt, optNonEmpty, params, runEffect, writeToolMeta } from "./tool-kit.js"

const TaskParameters = {
  space_id: OptionalSpaceIdSchema,
  key: optNonEmpty(
    "Exact key of the Task, from task_get or space_board_read. Omit for the Task this run works on.",
    200
  )
}

const LineIdSchema = Schema.Int.check(Schema.isGreaterThan(0))

const KIND_NAME: Record<ContractLine["kind"], string> = {
  rule: "rule",
  criterion: "done-when criterion",
  decision: "decision"
}

const resolveTask = async (
  services: TaskToolServices,
  ctx: ToolContext<ServerRunContext>,
  input: { readonly space_id?: string | undefined; readonly key?: string | undefined },
  thisChatOnly: boolean
): Promise<{ readonly itemId: string; readonly contract: TaskContract }> => {
  if (input.key !== undefined) {
    const task = await readTaskAt(services, ctx, input.space_id, input.key)
    if (thisChatOnly && task.home_session_id !== ctx.run.sessionId)
      throw toolRefusal(
        "Propose lines only for a Task this chat works on or started; the owner's words here are about it, not about another chat's Task.",
        "Not this chat's Task"
      )
    const snapshot = await runWork(services.work.taskContext(task.item_id), ctx.signal)
    if (snapshot === undefined) throw toolRefusal("The Task is gone.", "Task not found")
    return { itemId: snapshot.itemId, contract: snapshot.contract }
  }
  const own =
    (await runWork(services.work.continuationContext(ctx.run.runId), ctx.signal)) ??
    (await runWork(services.work.chatTask(ctx.run.sessionId), ctx.signal))?.task
  if (own === undefined)
    throw toolRefusal(
      "This run works on no Task. Name one with key (from space_board_read or task_get).",
      "No Task here"
    )
  return { itemId: own.itemId, contract: own.contract }
}

const savedLine = (contract: TaskContract, lineId: number): ContractLine => {
  const line = contract.lines.find((entry) => entry.lineId === lineId)
  if (line === undefined)
    throw toolRefusal(
      `L${lineId} is not a saved line of this Task's contract. Read the Task contract and name one of its lines.`,
      "No such line"
    )
  return line
}

const proposalCard = (contract: TaskContract, change: ContractChange): StoredRunQuestionContent => {
  if (change.kind === CONTRACT_CHANGE.retire) {
    const line = savedLine(contract, change.line_id)
    return {
      prompt: `Remove this ${KIND_NAME[line.kind]} from the Task?`,
      detail: line.text,
      choices: [{ id: "remove", label: "Remove" }]
    }
  }
  const replaced = change.replaces === undefined ? undefined : savedLine(contract, change.replaces)
  const kind = KIND_NAME[change.line.kind]
  return {
    prompt:
      replaced === undefined
        ? `Add this ${kind} to the Task?`
        : `Replace this ${kind} for the Task?`,
    detail: [
      ...(replaced === undefined ? [] : [`~~${replaced.text}~~`]),
      change.line.text,
      ...(change.line.kind === CONTRACT_LINE_KIND.decision && change.line.rejected !== undefined
        ? [`Rejected: ${change.line.rejected}`]
        : [])
    ].join("  \n"),
    choices: [{ id: "save", label: "Save" }]
  }
}

const missingLine = (): never => {
  throw toolFault("Send line or remove.", "Nothing proposed")
}

const makeTaskContractTools = (services: TaskToolServices): ReadonlyArray<ServerTool> => [
  defineServerTool({
    name: "task_contract_propose",
    summary: "Proposes a rule, a done-when criterion or a decision for a Task.",
    discovery: { group: "task_contract" },
    description:
      "Propose a change to a Task's contract from the owner's words in this turn: a standing rule, a done-when criterion, or a decision with the options it rejected; or the removal of a saved line. The owner sees a card with the line word for word, and with the saved line it contradicts when you name one in replaces; only their Save keeps it, as written: use the owner's exact words, and when they answer with other words, propose again with those. Propose when the owner states an order meant to hold for the Task, a measure of done, or a choice between options; not for one-off requests. You cannot change or remove a saved line yourself. Only the owner's own turn proposes: in a background run, ask the owner with ask_user, or wait on them with task_wait (waiting_on you), and the change is proposed in their turn. A rule about what Arden may do without asking is a permission: offer it with ask_user and permission, not here.",
    parameters: Schema.toStandardSchemaV1(
      Schema.Struct({
        ...TaskParameters,
        line: optDesc(
          ContractLineInputSchema,
          'One line in the owner\'s own terms: a rule the work keeps to ("Keep at least 3 runs going"), a done-when criterion that evidence can show ("The eval scores 0.8 or more on the held-out set"), or a decision with the options it rejected. Keep the owner\'s words; do not soften or widen them.'
        ),
        replaces: optInt(
          "With line: the saved line (L<n> → n) the new line contradicts. The card shows it, and the owner's confirmation retires it. Judge this yourself against the Task contract.",
          1
        ),
        remove: optInt("Instead of line: a saved line the owner asked to drop (L<n> → n).", 1)
      }).check(
        Schema.makeFilter((input) => {
          if ((input.line === undefined) === (input.remove === undefined))
            return "Send exactly one of line or remove"
          if (input.replaces !== undefined && input.line === undefined)
            return "replaces goes with line"
          return undefined
        })
      )
    ),
    metadata: writeToolMeta({
      effect: "run_record",
      display_name: "Propose Task line",
      source: "_spaces",
      destructive: false,
      concurrency_group: "space_work",
      approval_preview: "Propose a line for a Task's contract."
    }),
    execute: async (input, ctx, effects) => {
      if (ctx.run.authority.actor.kind !== ACTOR.person)
        throw toolRefusal(
          "Only the owner's own turn proposes a contract line. To add, remove or reword one, ask the owner with ask_user, or wait on them with task_wait (waiting_on you); the change is proposed in their turn.",
          "Not proposed"
        )
      const task = await resolveTask(services, ctx, input, true)
      const change: ContractChange =
        input.remove === undefined
          ? {
              kind: "add",
              line: input.line ?? missingLine(),
              ...(input.replaces === undefined ? {} : { replaces: input.replaces })
            }
          : { kind: "retire", line_id: input.remove }
      const content = proposalCard(task.contract, change)
      const question = await applyWork(
        effects,
        services.work.askQuestion({
          runId: ctx.run.runId,
          toolCallId: ctx.toolCallId,
          content,
          contractProposal: { itemId: task.itemId, change }
        }),
        ctx.signal,
        (error) =>
          error instanceof WorkStoreError ? toolFailure(error, "Not proposed") : workFailure(error)
      )
      const chat = await runEffect(
        services.sessions.loadHistoryHeader(ctx.run.sessionId).pipe(
          Effect.map((header) => header ?? undefined),
          Effect.orElseSucceed(() => undefined)
        ),
        ctx.signal
      )
      return {
        result: `Proposed (question_id ${question.question_id}): ${content.prompt} The owner sees it as a card; only their answer saves it, so do not say it is saved. Carry on with the work; their answer arrives at your next step.`,
        preview: content.prompt,
        data: questionData(question),
        host: appliedReceipt(
          ctx,
          inChatTarget({
            resourceRef: `question:${question.question_id}`,
            title: content.prompt,
            chat
          })
        )
      }
    }
  }),
  defineServerTool({
    name: "task_criterion_met",
    summary: "Records the evidence that a Task's criterion is met.",
    discovery: { group: "task_contract" },
    description:
      "Record that one done-when criterion of a Task's contract is met, citing evidence the server resolves from its own records: a tool call of this Task's runs that succeeded (a command only with exit code 0), a file that exists, a result saved in the Task, or a link a run fetched with web_fetch. Anything it cannot resolve is refused with the reason; uncertain evidence means the criterion is not met. task_finish refuses done while a criterion has no recorded evidence.",
    parameters: params({
      ...TaskParameters,
      line_id: LineIdSchema.annotate({
        description: "The done-when criterion this evidence meets (L<n> → n)."
      }),
      evidence: EvidenceInputSchema.annotate({
        description:
          "What shows the criterion is met. The server resolves it from its own records and refuses what it cannot resolve; your description is not evidence."
      })
    }),
    metadata: taskWriteMetadata("Meet Task criterion", "Record evidence for a Task criterion."),
    execute: async (input, ctx, effects) => {
      const task = await resolveTask(services, ctx, input, false)
      const met = await applyWork(
        effects,
        services.work.meetCriterion({
          itemId: task.itemId,
          lineId: input.line_id,
          evidence: input.evidence
        }),
        ctx.signal,
        (error) =>
          error instanceof WorkStoreError &&
          (error.reason === STORE_REASON.invalid || error.reason === STORE_REASON.not_found)
            ? toolRefusal(`Not recorded: ${error.message}`, "Evidence refused")
            : workFailure(error)
      )
      const left =
        met.unmet === 0
          ? "Every done-when criterion is met; finish the Task with task_finish once its outcome is reached."
          : `${met.unmet} done-when ${met.unmet === 1 ? "criterion is" : "criteria are"} still unmet.`
      return {
        result: `Recorded for L${met.lineId}: ${evidenceWords(met.evidence)}. ${left}`,
        preview: `L${met.lineId} met`,
        data: { line_id: met.lineId, evidence: met.evidence, unmet: met.unmet }
      }
    }
  })
]

export const taskContractTools = Effect.gen(function* () {
  return makeTaskContractTools({
    work: yield* WorkStore,
    sessions: yield* SessionQueries,
    spaces: yield* SpaceStore
  })
})
