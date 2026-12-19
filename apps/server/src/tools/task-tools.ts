import { countOf } from "@arden-hq/std/count"
import { ToolExecutionError, type ToolContext, type ToolResultOutput } from "@arden-hq/loop"
import {
  SpaceTaskCaptureInputSchema,
  WorkTaskKeySchema
} from "@arden-hq/protocol/effect/spaces/work"
import {
  SPACE_TASK_RUNS_IN,
  SPACE_TASK_WAITING_ON,
  TASK_STATUS
} from "@arden-hq/protocol/spaces/work"
import { Effect, Option, Schema } from "effect"
import { ACTOR, actsAsPerson, rootOf } from "../execution/authority.js"
import { boundary, VERDICT, WORK_REACH } from "../execution/decide.js"
import { recordApplied, type CallEffects } from "../execution/tool-effect.js"
import { AutomationId } from "../persistence/automations/model.js"
import { STORE_REASON } from "../persistence/errors.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { SpaceStore } from "../persistence/spaces/store.js"
import { activityWords } from "../persistence/work/public.js"
import {
  TASK_EXECUTION_RECEIPT,
  WorkStore,
  WorkStoreError,
  type TaskAddress,
  type TaskExecutionReceipt,
  type TaskScope
} from "../persistence/work/store.js"
import {
  TaskDirectionChanged,
  taskDirectionReview,
  type TaskDirectionReceipt
} from "../persistence/work/task-direction.js"
import { TASK_WRITE_PROOF } from "../persistence/work/completion-write.js"
import { TASK_DONE_RECEIPT, TaskDoneDossiers, type TaskDoneReceipt } from "../persistence/work/task-done.js"
import { TASK_DONE_VERDICT, TaskDoneCritic } from "../critic/task-done.js"
import { KeyedTaskDraftSchema } from "../persistence/work/task-input.js"
import {
  ModelCompletionEvidenceSchema,
  TaskPatchSchema,
  type TaskPatch
} from "../persistence/work/task-patch.js"
import type { TaskRecord } from "../persistence/work/task-record.js"
import { askUserQuestion, questionData } from "./ask-user-input.js"
import { appliedReceipt } from "./call-receipt.js"
import {
  defineServerTool,
  type ServerApprovalPrompt,
  type ServerTool,
  type ServerToolMetadataInput
} from "./define.js"
import { refusalError } from "./refusal.js"
import { observedKey, type ServerRunContext } from "./run-context.js"
import { chatSpaceIdOf, noSpace, spaceOfRef } from "./spaces.js"
import {
  TASK_BODY_DESCRIPTION,
  TASK_OWNER_DESCRIPTION,
  TASK_SPACE_RULE,
  TASK_TEXT_DESCRIPTION,
  TASK_USER_FACING,
  namedLink,
  taskHandle,
  taskRevision,
  taskUrl
} from "./task-handle.js"
import { toolFailure, toolFault, toolRefusal } from "./tool-failure.js"
import {
  ann,
  approvalCard,
  enc,
  optDesc,
  params,
  readToolMeta,
  runEffect,
  runTool,
  trimField,
  writeToolMeta
} from "./tool-kit.js"

type WorkTarget =
  | {
      readonly kind: "job"
      readonly automationId: AutomationId
      readonly spaceId: string | undefined
    }
  | { readonly kind: "space"; readonly spaceId: string }
  | { readonly kind: "chat"; readonly sessionId: string }

export interface TaskToolServices {
  readonly work: WorkStore["Service"]
  readonly sessions: SessionQueries["Service"]
  readonly spaces: SpaceStore["Service"]
  readonly doneCritic?: TaskDoneCritic["Service"] | undefined
  readonly doneDossiers?: TaskDoneDossiers["Service"] | undefined
}

export const workFailure = (error: WorkStoreError | TaskDirectionChanged): ToolExecutionError =>
  error instanceof TaskDirectionChanged
    ? taskDirectionReview()
    : toolFailure(
        error,
        error.reason === STORE_REASON.conflict ? "Task changed" : "Task update failed"
      )

const updateFailure = (error: WorkStoreError | TaskDirectionChanged): ToolExecutionError =>
  error instanceof WorkStoreError && error.reason === STORE_REASON.conflict
    ? toolFault(
        `${error.message}. Read it again with task_get, check what changed, and retry only if your change still applies.`,
        "Task changed"
      )
    : workFailure(error)

export const runWork = <A>(
  effect: Effect.Effect<A, WorkStoreError | TaskDirectionChanged>,
  signal: AbortSignal,
  mapErr: (error: WorkStoreError | TaskDirectionChanged) => ToolExecutionError = workFailure
): Promise<A> => runEffect(effect.pipe(Effect.mapError(mapErr)), signal)

export const applyWork = <A>(
  effects: CallEffects,
  effect: Effect.Effect<A, WorkStoreError | TaskDirectionChanged>,
  signal: AbortSignal,
  mapErr: (error: WorkStoreError | TaskDirectionChanged) => ToolExecutionError = workFailure
): Promise<A> => recordApplied(effects, runWork(effect, signal, mapErr))

const scopeOf = (target: Exclude<WorkTarget, { readonly kind: "job" }>): TaskScope =>
  target.kind === "space"
    ? { kind: "space", spaceId: target.spaceId }
    : { kind: "chat", sessionId: target.sessionId }

const resolveWorkTarget = async (
  services: TaskToolServices,
  { run, signal }: ToolContext<ServerRunContext>,
  requestedSpaceRef: string | undefined,
  op: "create" | "change"
): Promise<WorkTarget> => {
  const requestedSpaceId =
    requestedSpaceRef === undefined
      ? undefined
      : (await spaceOfRef(services, requestedSpaceRef, signal)).space_id
  const chatSpaceId = await chatSpaceIdOf(services.sessions, run.sessionId, signal)
  const verdict = boundary(run.authority, {
    kind: "space_work",
    requested_space_id: requestedSpaceId,
    chat_space_id: chatSpaceId,
    op
  })
  if (verdict.kind !== VERDICT.allow) {
    const root = rootOf(run.authority.actor)
    let what =
      "A job (a system Automation, a Space's Task, and their agents) changes only Work owned by its own Space and cannot start a Task"
    if (root === ACTOR.unrecorded)
      what = "This run's authority was not recorded, so it cannot change Work"
    else if (root === ACTOR.person)
      what = "An agent changes Work only on the Space of the chat that started it"
    throw refusalError({
      what,
      rule: "boundary",
      instead: verdict.kind === VERDICT.deny ? verdict.instead : []
    })
  }
  let target: WorkTarget
  if (verdict.reach === WORK_REACH.full) {
    const spaceId = requestedSpaceId ?? chatSpaceId
    target =
      spaceId === undefined
        ? { kind: "chat", sessionId: run.sessionId }
        : { kind: "space", spaceId }
  } else if (verdict.reach === WORK_REACH.delegate) {
    const spaceId = requestedSpaceId ?? run.authority.owns.space_id ?? chatSpaceId
    if (spaceId === undefined) throw await noSpace(services, undefined, signal)
    target = { kind: "space", spaceId }
  } else {
    const owner = run.authority.owns.automation_id
    if (owner === null)
      throw refusalError({
        what: "This run's authority was not recorded, so it cannot change Work",
        rule: "boundary",
        instead: [{ kind: "report" }]
      })
    target = {
      kind: "job",
      automationId: AutomationId.make(owner),
      spaceId: requestedSpaceId === chatSpaceId ? undefined : requestedSpaceId
    }
  }
  return target
}

const readTarget = (
  services: TaskToolServices,
  ctx: ToolContext<ServerRunContext>,
  target: WorkTarget,
  key: string
): Promise<TaskRecord> =>
  runWork(
    target.kind === "job"
      ? services.work.getFromJob(target.automationId, key, target.spaceId)
      : services.work.get({ kind: "key", scope: scopeOf(target), key }),
    ctx.signal
  )

export const readTaskAt = async (
  services: TaskToolServices,
  ctx: ToolContext<ServerRunContext>,
  spaceRef: string | undefined,
  key: string
): Promise<TaskRecord> =>
  readTarget(services, ctx, await resolveWorkTarget(services, ctx, spaceRef, "change"), key)

const requireUnchangedSinceRead = (run: ServerRunContext, task: TaskRecord): void => {
  const seen = run.observations.observed(observedKey.task(task.item_id))
  if (seen === undefined)
    throw toolFault(
      "This run has not read the Task. Read it with task_get, check what it says, and retry only if your change still applies.",
      "Task not read"
    )
  if (seen !== taskRevision(task))
    throw toolFault(
      "The Task changed since this run read it. Read it again with task_get, check what changed, and retry only if your change still applies.",
      "Task changed"
    )
}

const fromWorker = (target: WorkTarget, ctx: ToolContext<ServerRunContext>): boolean =>
  target.kind === "job" || rootOf(ctx.run.authority.actor) === ACTOR.taskWorker

const jobPatchFields = new Set([
  "blocked",
  "waiting_on",
  "block_reason",
  "next_attempt_at",
  "completion_result",
  "completion_evidence",
  "completion_note",
  "continuation_context"
])

const refuseWidePatch = (patch: TaskPatch, ownTask: boolean): void => {
  const refused = Object.keys(patch).filter((field) => {
    if (field === "status")
      return patch.status !== TASK_STATUS.done && patch.status !== TASK_STATUS.cancelled
    if (field === "body") return !ownTask
    return !jobPatchFields.has(field)
  })
  if (refused.length > 0)
    throw toolRefusal(
      `A run cannot set ${refused.join(", ")} on a Task. It may finish or cancel it (task_finish), wait on something external or book a next check (task_wait), save internal continuation_context, and change its own Task's body. Other fields belong to the user — raise it with task_comment instead.`,
      "Field not writable by a run"
    )
}

const refuseCapChange = (patch: TaskPatch, worker: boolean): void => {
  if (Object.keys(patch).length > 1)
    throw toolFault(
      "Change the Task's token cap alone, in its own task_update call",
      "Separate cap change"
    )
  if (worker)
    throw toolRefusal(
      "A Task's cap is the user's: a job or a Task's own run never changes it. Raise it with task_comment instead.",
      "Cap not set"
    )
}

const tokenBudgetCard = (
  work: WorkStore["Service"],
  address: TaskAddress,
  input: { readonly key: string; readonly cap: number | null }
): Effect.Effect<ServerApprovalPrompt | undefined, WorkStoreError> =>
  work.get(address).pipe(
    Effect.map((task): ServerApprovalPrompt | undefined => {
      if (task.token_budget === null || (input.cap !== null && input.cap <= task.token_budget))
        return undefined
      const cap = input.cap === null ? "no token cap" : countOf(input.cap, "token")
      return approvalCard({
        preview: `Token cap: ${cap}`,
        title:
          input.cap === null ? "Remove this Task's token cap?" : `Raise this Task's cap to ${cap}?`,
        fields: [["Task", input.key]],
        approve_label: "Set cap",
        reject_label: "Don't set",
        data: { reviewer: "user" }
      })
    })
  )

const taskUpdateConfirmation = (
  task: { readonly task_ref: string; readonly text: string },
  patch: TaskPatch
): { readonly result: string; readonly preview: string } => {
  const link = namedLink(task.text, taskUrl(task))
  if (patch.completion_result !== undefined)
    return {
      result: [patch.completion_result, patch.completion_note, link]
        .filter((part): part is string => part !== undefined)
        .join("\n\n"),
      preview: "Task completed"
    }
  if (patch.blocked === true)
    return { result: `${link} waits: ${patch.block_reason ?? ""}`, preview: "Task waiting" }
  if (patch.status === undefined)
    return { result: `Saved changes to ${link}.`, preview: "Task changes saved" }
  switch (patch.status) {
    case "cancelled":
      return {
        result: `Marked ${link} cancelled. Its other runs lose their authority and end at their next step.`,
        preview: "Task marked cancelled"
      }
    case "deferred":
      return {
        result: `Deferred ${link}. Any active run stops separately.`,
        preview: "Task deferred"
      }
    case "done":
      return {
        result: `Marked ${link} done. Its other runs lose their authority and end at their next step.`,
        preview: "Task marked done"
      }
    case "open":
      return { result: `Reopened ${link}.`, preview: "Task reopened" }
  }
}

const executionWords = (receipt: TaskExecutionReceipt): string => {
  switch (receipt.kind) {
    case TASK_EXECUTION_RECEIPT.saved:
      return "Saved; execution has not started or been queued."
    case TASK_EXECUTION_RECEIPT.queued:
      return "Work queued; it has not started yet."
    case TASK_EXECUTION_RECEIPT.working:
      return "Working now."
    case TASK_EXECUTION_RECEIPT.scheduled:
      return `Next check scheduled for ${receipt.at}.`
    case TASK_EXECUTION_RECEIPT.inactive:
      return `Current state: ${receipt.state}.`
  }
}

const renderTask = (run: ServerRunContext, task: TaskRecord): ToolResultOutput => {
  const words = task.status === TASK_STATUS.open ? activityWords(task) : undefined
  return {
    result: [
      `${namedLink(task.text, taskUrl(task))} (${taskHandle(run, task)})`,
      `Status: ${task.status}${task.blocked ? `, waiting on ${task.waiting_on ?? "you"}` : ""}${words === undefined ? "" : `, ${words}`}; runs in ${task.runs_in === SPACE_TASK_RUNS_IN.chat ? "its chat" : "the background"}; owner ${task.owner}.`,
      ...(task.token_budget === null ? [] : [`Token budget: ${task.token_budget}.`]),
      ...(task.next_attempt_at === null ? [] : [`Next check: ${task.next_attempt_at}.`]),
      ...(task.body === null ? [] : ["", task.body])
    ].join("\n"),
    preview: task.text,
    data: { task }
  }
}

export const OptionalSpaceRefSchema = optDesc(
  Schema.NonEmptyString.check(Schema.isMaxLength(512)),
  "Exact space_ref from space_list. Omit to use this chat's Space. An Automation's own chat names the Space."
)
const TaskKeyParameterSchema = enc(
  WorkTaskKeySchema,
  "Exact key from task_get or space_board_read."
)
const TaskChangeBase = {
  space_ref: OptionalSpaceRefSchema,
  key: TaskKeyParameterSchema
}
const patchFields = TaskPatchSchema.fields
const draftFields = KeyedTaskDraftSchema.fields
const continuationContext = ann(
  patchFields.continuation_context,
  "The Task's state record, which its next wake reads first: done (finished results, each with the record or link that shows it), in_progress (each job still running, with its handle: a run id, a PID, a URL), decided, rejected (each option turned down, with why) and next (the next concrete steps). Save it in the call that ends a wake. Each section given replaces that section; a section left out keeps what the record holds; null clears the record. At most 8 short lines a section; keep full evidence in referenced records. Saved atomically with this change; not shown as a Task update, and it does not change authority or override current Task fields and user instructions."
)

const applyTaskChange = async (
  services: TaskToolServices,
  input: {
    readonly space_ref?: string | undefined
    readonly key: string
    readonly patch: TaskPatch
  },
  ctx: ToolContext<ServerRunContext>,
  effects: CallEffects
): Promise<ToolResultOutput> => {
  const cap = input.patch.token_budget
  const target = await resolveWorkTarget(services, ctx, input.space_ref, "change")
  if (cap !== undefined) refuseCapChange(input.patch, fromWorker(target, ctx))
  const asksUser = target.kind === "job" && input.patch.waiting_on === SPACE_TASK_WAITING_ON.you
  const { blocked: _b, waiting_on: _w, block_reason: blockReason, ...rest } = input.patch
  const patch: TaskPatch = asksUser ? rest : input.patch
  if (asksUser && blockReason === undefined)
    throw toolFault(
      "Say what you need from the user: set block_reason to one direct question or instruction. It reaches them as a question, and their answer resumes the Task.",
      "block_reason required"
    )
  if (target.kind === "job")
    refuseWidePatch(
      patch,
      ctx.run.authority.owns.task_item_id !== null &&
        rootOf(ctx.run.authority.actor) === ACTOR.taskWorker
    )
  if (patch.blocked === true && patch.block_reason === undefined)
    throw toolFault(
      'Say what unblocks it: set block_reason to one direct instruction, such as "Reconnect Gmail for tim@example.com" or "Sign in to LinkedIn in the in-app browser".',
      "block_reason required"
    )
  const current = await readTarget(services, ctx, target, input.key)
  requireUnchangedSinceRead(ctx.run, current)
  const reviewedDirection =
    patch.status === TASK_STATUS.done && current.status !== TASK_STATUS.done
      ? await checkTaskDone(services, current, patch, ctx)
      : undefined
  const save = () => {
    if (target.kind === "job")
      return services.work.updateFromJob(
        target.automationId,
        input.key,
        current.updated_at,
        patch,
        target.spaceId,
        ctx.run.runId,
        ctx.toolCallId,
        reviewedDirection
      )
    const address = { kind: "key", scope: scopeOf(target), key: input.key } as const
    if (cap === undefined)
      return services.work.update(
        address,
        current.updated_at,
        patch,
        ctx.run.runId,
        ctx.toolCallId,
        undefined,
        reviewedDirection
      )
    return services.work.update(
      address,
      current.updated_at,
      { token_budget: cap },
      ctx.run.runId,
      ctx.toolCallId,
      "user"
    )
  }
  const updated =
    asksUser && Object.keys(patch).length === 0
      ? undefined
      : await applyWork(effects, save(), ctx.signal, updateFailure)
  if (asksUser && blockReason !== undefined) {
    const question = await applyWork(
      effects,
      services.work.askQuestion({
        runId: ctx.run.runId,
        toolCallId: ctx.toolCallId,
        content: askUserQuestion({ prompt: blockReason, detail: null }),
        reuseOpenTaskQuestion: true
      }),
      ctx.signal,
      (error) =>
        error instanceof WorkStoreError
          ? toolFailure(error, "Question not asked")
          : workFailure(error)
    )
    return {
      result: `The Task is waiting on the question; the user sees it as a card, and answering it resumes the Task.${updated === undefined ? "" : " The other fields were saved."} Continue independent work, or end this Run while waiting for the answer.`,
      preview: question.content.prompt,
      data: questionData(question)
    }
  }
  if (updated === undefined) throw new Error("A Task change without a question saves the Task")
  const execution = await taskExecution(services, updated.item_id, ctx.signal)
  const confirmation = taskUpdateConfirmation(updated, patch)
  return {
    result: `${confirmation.result}\n\n${taskHandle(ctx.run, updated)}`,
    preview: confirmation.preview,
    data: { task: updated, execution, task_url: taskUrl(updated) }
  }
}

const taskExecution = (
  services: Pick<TaskToolServices, "work">,
  itemId: string,
  signal: AbortSignal
) => runTool(services.work.execution(itemId), signal, "Task execution unavailable")

export const taskWriteMetadata = (displayName: string, preview: string): ServerToolMetadataInput =>
  writeToolMeta({
    effect: "arden_db",
    scopes: ["worker", "agent_research", "agent_code"],
    display_name: displayName,
    approval_preview: preview,
    source: "_spaces",
    concurrency_group: "space_work",
    destructive: false
  })

const verifyCitedReceipts = (cited: ReadonlyArray<TaskDoneReceipt>): void => {
  for (const receipt of cited) {
    if (receipt.kind === TASK_DONE_RECEIPT.missing) {
      throw toolFault(
        `Completion evidence could not be found (${receipt.cited}). Cite a confirmed write or saved file in this Run.`,
        "Missing evidence"
      )
    }
    if (receipt.kind !== TASK_DONE_RECEIPT.call) continue
    if (!receipt.wrote) {
      throw toolFault(
        "Completion evidence must identify a confirmed write in this Run. A read or unfinished call does not prove delivery.",
        "Not a write"
      )
    }
    if (receipt.proof === TASK_WRITE_PROOF.unchanged) {
      throw toolFault(
        "That call changed nothing: it found its target already in that state, which is read evidence, not a write. Record it with task_criterion_met, or cite the write that made the change.",
        "Not a write"
      )
    }
    if (receipt.proof === TASK_WRITE_PROOF.unproven) {
      throw toolFault(
        "That write failed or its outcome is unconfirmed. Preserve the draft with task_save_result; keep the Task open if the requested publication is still missing.",
        "Unproven write"
      )
    }
  }
}

const checkTaskDone = async (
  services: TaskToolServices,
  task: TaskRecord,
  patch: TaskPatch,
  ctx: ToolContext<ServerRunContext>
): Promise<TaskDirectionReceipt | undefined> => {
  const evidence = patch.completion_evidence
  const result = patch.completion_result
  if (services.doneDossiers === undefined || evidence === undefined || result === undefined)
    return undefined
  const dossier = await runWork(
    services.doneDossiers.read({ itemId: task.item_id, runId: ctx.run.runId, evidence }),
    ctx.signal
  )
  if (dossier === undefined) throw taskDirectionReview()
  verifyCitedReceipts(dossier.cited)
  if (dossier.criteria.length === 0) return dossier.direction
  const critic = services.doneCritic
  const verdict =
    critic === undefined
      ? undefined
      : await runEffect(
          critic
            .review({ dossier, result, sessionId: ctx.run.sessionId, signal: ctx.signal })
            .pipe(
              Effect.timeout("20 seconds"),
              Effect.tapError((cause) =>
                Effect.logWarning("Task completion critic failed", {
                  itemId: task.item_id,
                  cause
                })
              )
            ),
          ctx.signal
        ).catch((cause: unknown) => {
          if (ctx.signal.aborted) throw cause
          return undefined
        })
  if (verdict === undefined)
    throw toolFault(
      "The completion check is unavailable. The Task stays open. Try again when the Helper is available, or ask the user to confirm the outcome.",
      "Completion check unavailable"
    )
  const gap = verdict.gap ?? "a done-when criterion has no evidence that shows its outcome"
  switch (verdict.verdict) {
    case TASK_DONE_VERDICT.met:
      if (!dossier.criteria.every(({ lineId }) => verdict.checkedCriteria.includes(`L${lineId}`)))
        throw toolFault(
          "The completion check did not cover every criterion. Try finishing again.",
          "Needs proof"
        )
      return dossier.direction
    case TASK_DONE_VERDICT.unmet:
      throw toolFault(
        `Not done: ${gap} The Task stays open. Do that and finish again, or wait on someone with task_wait, or ask the user with ask_user.`,
        "Not done yet"
      )
    case TASK_DONE_VERDICT.uncertain:
      throw toolFault(
        `Not finished: the evidence does not prove it. ${gap} Cite a confirmed write that shows it, or ask the user to confirm it with ask_user. The Task stays open.`,
        "Needs proof"
      )
  }
}

const makeTaskTools = (services: TaskToolServices): ReadonlyArray<ServerTool> => [
  defineServerTool({
    name: "task_get",
    summary: "Reads a Task.",
    discovery: { group: "tasks" },
    description:
      "Read one Task: the Task this chat works on, one by key, or (in the user's own chats and their Automations) one by the task_ref a Task link or event names. It returns what the Task asks, where it stands, and the key the change tools take.",
    parameters: Schema.toStandardSchemaV1(
      Schema.Struct({
        space_ref: OptionalSpaceRefSchema,
        key: optDesc(
          TaskKeyParameterSchema,
          "Exact key of the Task. Omit to read the Task this chat works on."
        ),
        task_ref: optDesc(
          Schema.NonEmptyString.check(Schema.isMaxLength(200)),
          "Exact task_ref, the name in a Task link (arden:task/<task_ref>): reads that Task wherever it is, a chat's own Task too. Only the user's own chats and their Automations read by task_ref; other runs use key. Use it instead of space_ref and key."
        )
      }).check(
        Schema.makeFilter((input) =>
          input.task_ref !== undefined && (input.key !== undefined || input.space_ref !== undefined)
            ? { path: ["task_ref"], issue: "pass task_ref alone, without space_ref or key" }
            : undefined
        )
      )
    ),
    metadata: readToolMeta({
      background: true,
      display_name: "Read Task",
      approval_preview: "Read a Task.",
      source: "_spaces"
    }),
    execute: async (input, ctx) => {
      if (input.task_ref !== undefined) {
        if (!actsAsPerson(ctx.run.authority.actor))
          throw toolRefusal(
            "Only the user's own runs and their Automations read a Task by task_ref. Read a Task on this run's Space with task_get(key=...), or space_board_read.",
            "Task not read"
          )
        const task = await runWork(
          services.work.get({ kind: "ref", taskRef: input.task_ref }),
          ctx.signal,
          (error) =>
            error instanceof WorkStoreError && error.reason === STORE_REASON.not_found
              ? toolRefusal(
                  `No Task has task_ref ${JSON.stringify(input.task_ref)}; it may have been deleted. Find it with space_board_read.`,
                  "Task not found"
                )
              : workFailure(error)
        )
        return renderTask(ctx.run, task)
      }
      if (input.key === undefined) {
        const current = await runWork(
          services.work.chatTask(ctx.run.sessionId),
          ctx.signal,
          (error) =>
            error instanceof WorkStoreError
              ? toolFailure(error, "Task unavailable")
              : workFailure(error)
        )
        if (current === undefined)
          return {
            result:
              "This chat works on no Task. Name one by key, or read the board with space_board_read.",
            preview: "No Task here"
          }
        return renderTask(
          ctx.run,
          await runWork(
            services.work.get({ kind: "item", itemId: current.task.itemId }),
            ctx.signal
          )
        )
      }
      return renderTask(ctx.run, await readTaskAt(services, ctx, input.space_ref, input.key))
    }
  }),
  defineServerTool({
    name: "task_start",
    summary: "Starts a Task.",
    discovery: { group: "tasks" },
    description: `Start one Task: on this chat's Space or on a named Space. A key that names a live Task is refused (change that Task instead); a key that names an archived Task revives it. Only the user's own chats and their Automations start Tasks. ${TASK_SPACE_RULE}`,
    parameters: params({
      space_ref: OptionalSpaceRefSchema,
      capture: ann(
        SpaceTaskCaptureInputSchema,
        "Why tracking is needed: explicit means the user asked to create or track a Task, or to keep working on something until it is done; long_horizon means ongoing ownership or later follow-up. Ordinary requests, complexity and tool count do not warrant a Task. Inferred capture is reserved for Space inference. Include one concrete reason."
      ),
      key: enc(
        draftFields.key,
        "Stable lowercase key for later changes. Check space_board_read or task_get first: a live Task with this key makes the call fail."
      ),
      text: enc(draftFields.text, TASK_TEXT_DESCRIPTION).pipe(Schema.check(Schema.isMaxLength(80))),
      body: ann(draftFields.body, `${TASK_BODY_DESCRIPTION} Null clears the body.`),
      owner: ann(draftFields.owner, TASK_OWNER_DESCRIPTION),
      runs_in: ann(
        draftFields.runs_in,
        'Where Arden works on it. Omit for "background", the default: it runs on its own and reports updates, questions, and results back to its home conversation (the Space\'s conversation when started on a Space, or this chat when started from an ordinary chat). Required in a Space\'s own conversation, where multiple Tasks run in parallel. "chat" runs in place only in an ordinary chat, not a Space\'s own conversation.'
      ),
      token_budget: ann(
        draftFields.token_budget,
        "A token cap across all of its runs. Set it only when the user asked for one."
      )
    }),
    metadata: writeToolMeta({
      effect: "arden_db",
      display_name: "Start Task",
      approval_preview: "Start a Task.",
      source: "_spaces",
      concurrency_group: "space_work",
      destructive: false
    }),
    execute: async (input, ctx, effects) => {
      const target = await resolveWorkTarget(services, ctx, input.space_ref, "create")
      if (target.kind === "job") throw new Error("A background run cannot start a Task")
      const { space_ref: _spaceRef, capture, ...taskInput } = input
      const task = await applyWork(
        effects,
        services.work.createFromChat({
          scope: scopeOf(target),
          input: taskInput,
          sessionId: ctx.run.sessionId,
          runId: ctx.run.runId,
          toolCallId: ctx.toolCallId,
          capture
        }),
        ctx.signal,
        (error) =>
          error instanceof WorkStoreError && error.reason === STORE_REASON.conflict
            ? toolRefusal(
                `${error.message}. Change it with task_update, task_wait or task_finish and its key instead of starting it again.`,
                "Task key already exists"
              )
            : workFailure(error)
      )
      const execution = await taskExecution(services, task.item_id, ctx.signal)
      const where =
        task.runs_in === SPACE_TASK_RUNS_IN.chat
          ? "It works in this chat: keep going on it now, turn after turn, until it is done or needs the user."
          : executionWords(execution)
      return {
        result: `Started ${namedLink(task.text, taskUrl(task))} (${taskHandle(ctx.run, task)}). ${where}`,
        preview: task.text,
        data: { task, execution, task_url: taskUrl(task) }
      }
    }
  }),
  defineServerTool({
    name: "task_update",
    summary: "Changes a Task.",
    discovery: { group: "tasks" },
    description:
      "Change one Task: its text, details, owner, where it runs, whether it is open or put aside, its due text, its token_budget, or its internal continuation_context. Change token_budget alone in its own call; raising or removing it asks the user. To wait on someone or book a later check use task_wait; to finish or cancel it use task_finish. A Task run may change only its own Task's details and continuation_context.",
    parameters: params({
      ...TaskChangeBase,
      patch: enc(
        TaskPatchSchema.mapFields(
          () => ({
            continuation_context: continuationContext,
            text: enc(patchFields.text, `Replacement row. ${TASK_TEXT_DESCRIPTION}`).pipe(
              Schema.check(Schema.isMaxLength(80))
            ),
            body: ann(
              patchFields.body,
              `Replacement longer Task context; null clears it. ${TASK_USER_FACING}`
            ),
            status: optDesc(
              Schema.Literals(["open", "deferred"] as const),
              "open reopens or resumes it; deferred puts it aside. Finish it with task_finish instead."
            ),
            owner: ann(patchFields.owner, `Replacement owner. ${TASK_OWNER_DESCRIPTION}`),
            runs_in: ann(
              patchFields.runs_in,
              'Where Arden works on it: "background" runs on its own and reports back (required for a Space\'s own conversation); "chat" works in place only in an ordinary chat. Move an in-chat Task to "background" when it spans hours or several wakes, or when the user turns to something else; say so in one line.'
            ),
            due_at: ann(
              patchFields.due_at,
              "Display-only due text, up to 512 characters. Null clears it."
            ),
            token_budget: ann(
              patchFields.token_budget,
              "A token cap across all of its runs; null removes it. Change it alone, in its own call; raising or removing it asks the user on a card. A Task its spent cap stopped goes on when the new cap is above what it has used."
            )
          }),
          { unsafePreserveChecks: true }
        ),
        "Fields to change; provide at least one."
      )
    }),
    metadata: { ...taskWriteMetadata("Update Task", "Change a Task."), approval_bypass: true },
    approvalRequirement: async (input, ctx) => {
      const cap = input.patch.token_budget
      if (cap === undefined) return undefined
      const target = await resolveWorkTarget(services, ctx, input.space_ref, "change")
      refuseCapChange(input.patch, fromWorker(target, ctx))
      if (target.kind === "job") return undefined
      return runWork(
        tokenBudgetCard(
          services.work,
          { kind: "key", scope: scopeOf(target), key: input.key },
          { key: input.key, cap }
        ),
        ctx.signal
      )
    },
    execute: (input, ctx, effects) =>
      applyTaskChange(
        services,
        input.patch.status === TASK_STATUS.open
          ? { ...input, patch: { ...input.patch, blocked: false } }
          : input,
        ctx,
        effects
      )
  }),
  defineServerTool({
    name: "task_wait",
    summary: "Makes a Task wait for someone or for later.",
    discovery: { group: "tasks" },
    description:
      "Make one Task wait: on the user or something external until the one thing in block_reason happens, or until next_attempt_at. A Task run waiting on the user reuses its open question, or asks block_reason if none is open; their answer resumes the Task. Use ask_user when the user must decide; do not wait on recoverable failures or pending work.",
    parameters: params({
      ...TaskChangeBase,
      waiting_on: optDesc(
        Schema.Literals(["you", "external"] as const),
        "Who must act before it can go on: you (the user) or external (someone or something outside). Needs block_reason. Omit to only book next_attempt_at."
      ),
      block_reason: enc(
        patchFields.block_reason,
        'With waiting_on: the one concrete thing that unblocks this Task, as a direct instruction to whoever must act — "Reconnect Gmail for tim@example.com", "Sign in to LinkedIn in the in-app browser", "Wait for Greenhouse to reopen the role". Never describe your own state ("I need something", "blocked on input").'
      ),
      next_attempt_at: ann(
        patchFields.next_attempt_at,
        "ISO-8601 time to look at it again. Null clears a booked check."
      ),
      continuation_context: continuationContext
    }),
    metadata: taskWriteMetadata("Task waits", "Make a Task wait."),
    execute: (input, ctx, effects) => {
      const { space_ref, key, waiting_on, ...rest } = input
      if (waiting_on === undefined && rest.block_reason !== undefined)
        throw toolFault(
          "block_reason goes with waiting_on: say who must act.",
          "waiting_on required"
        )
      if (waiting_on === undefined && rest.next_attempt_at === undefined)
        throw toolFault(
          "Say what it waits for: waiting_on with block_reason, or next_attempt_at.",
          "Nothing to wait for"
        )
      return applyTaskChange(
        services,
        {
          space_ref,
          key,
          patch: { ...rest, ...(waiting_on === undefined ? {} : { blocked: true, waiting_on }) }
        },
        ctx,
        effects
      )
    }
  }),
  defineServerTool({
    name: "task_finish",
    summary: "Finishes or cancels a Task.",
    discovery: { group: "tasks" },
    description:
      "Finish one Task: done when its outcome is reached, with completion_result and completion_evidence (and completion_note if a write failed); cancelled when it duplicates another Task or no distinct outcome remains. A message alone never finishes a Task. Cancel it directly rather than asking the user to operate the Task menu.",
    parameters: params({
      ...TaskChangeBase,
      status: ann(
        Schema.Literals(["done", "cancelled"] as const),
        "done when its outcome is reached; cancelled when it duplicates another Task or no distinct outcome remains."
      ),
      completion_result: enc(
        patchFields.completion_result,
        "Required with done. One sentence, at most 140 characters: what came out of it first, then the one thing still open that needs the user, if any. Name the thing, not the contents of the packet. Link the report instead of describing it; the Task's peek has the rest. Requires completion_evidence. Save complete reports with task_save_result first. A draft does not fulfill an explicit requirement to publish elsewhere."
      ),
      completion_evidence: ann(
        Schema.optionalKey(ModelCompletionEvidenceSchema),
        "Required with done: saved Task file names or confirmed current-run write tool_call_ids, each with the requirement it fulfills. Failed/uncertain writes and reads are rejected."
      ),
      completion_note: enc(
        patchFields.completion_note,
        "Required if a write failed: briefly explain how it was recovered or why it was optional. Visible to the user. If required publication is still missing, keep the Task open."
      )
    }),
    metadata: taskWriteMetadata("Finish Task", "Finish a Task."),
    execute: async ({ space_ref, key, ...patch }, ctx, effects) =>
      applyTaskChange(services, { space_ref, key, patch }, ctx, effects)
  }),
  defineServerTool({
    name: "task_comment",
    summary: "Adds a note to a Task.",
    discovery: { group: "tasks" },
    description:
      "Add a note to one Task's history. A note is never the Task's result: a Task run's outcome is its final response, or completion_result when it finishes the Task. Comments never answer questions or wake work; use ask_user for a question.",
    parameters: params({
      space_ref: OptionalSpaceRefSchema,
      key: TaskKeyParameterSchema,
      body: trimField(
        `One or two short sentences, at most 600 characters: what changed, then what it means or happens next. Link detailed evidence instead of narrating it. ${TASK_USER_FACING}`,
        1,
        600
      )
    }),
    metadata: taskWriteMetadata("Comment on Task", "Comment on a Task."),
    execute: async (input, ctx, effects) => {
      const target = await resolveWorkTarget(services, ctx, input.space_ref, "change")
      const task = await readTaskAt(services, ctx, input.space_ref, input.key)
      const added = await applyWork(
        effects,
        target.kind === "job"
          ? services.work.commentFromJob(
              target.automationId,
              input.key,
              { body: input.body },
              target.spaceId,
              ctx.run.runId,
              ctx.toolCallId
            )
          : services.work.comment(
              { kind: "key", scope: scopeOf(target), key: input.key },
              { body: input.body },
              ctx.run.runId,
              ctx.toolCallId
            ),
        ctx.signal
      )
      return {
        result: `Added a ${namedLink("Task comment", taskUrl(task))}.`,
        preview: input.body,
        data: { comment: added, task_url: taskUrl(task) },
        host: appliedReceipt(ctx, {
          kind: "target",
          resourceRef: `task:${task.item_id}`,
          domain: "task",
          title: task.text,
          href: taskUrl(task)
        })
      }
    }
  })
]

export const taskTools = Effect.gen(function* () {
  const critic = yield* Effect.serviceOption(TaskDoneCritic)
  const dossiers = yield* Effect.serviceOption(TaskDoneDossiers)
  return makeTaskTools({
    work: yield* WorkStore,
    sessions: yield* SessionQueries,
    spaces: yield* SpaceStore,
    doneCritic: Option.getOrUndefined(critic),
    doneDossiers: Option.getOrUndefined(dossiers)
  })
})
