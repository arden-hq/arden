import { quoted } from "@arden-hq/std/count"
import {
  TASK_PROPOSAL_ORIGIN,
  TASK_PROPOSAL_RETIREMENT_EVIDENCE,
  TASK_PROPOSAL_STATUS,
  TASK_PROPOSAL_TASK
} from "@arden-hq/protocol/proposals"
import { SPACE_KIND } from "@arden-hq/protocol/spaces"
import { TASK_STATUS } from "@arden-hq/protocol/spaces/work"
import { WIKI_PAGE_LIFECYCLE } from "@arden-hq/protocol/wiki"
import { Effect, Schema } from "effect"
import { ConnectionItemStore } from "../persistence/connections/store.js"
import { TaskProposalStore } from "../persistence/proposals/store.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { SpaceStore } from "../persistence/spaces/store.js"
import { WorkStore } from "../persistence/work/store.js"
import { KeyedTaskDraftSchema } from "../persistence/work/task-input.js"
import type { TaskInferenceReview } from "../persistence/work/inference.js"
import type { TaskSourceRecord } from "../persistence/work/task-record.js"
import { Wiki } from "../wiki/service.js"
import type { Snapshot } from "../wiki/snapshot.js"
import { defineServerTool, type ServerTool } from "./define.js"
import { observedKey, type ServerRunContext } from "./run-context.js"
import { chatSpaceIdOf } from "./spaces.js"
import { runWork } from "./task-tools.js"
import {
  TASK_BODY_DESCRIPTION,
  TASK_OWNER_DESCRIPTION,
  TASK_SPACE_RULE,
  TASK_TEXT_DESCRIPTION,
  namedLink,
  taskUrl
} from "./task-handle.js"
import { toolFailure, toolRefusal } from "./tool-failure.js"
import {
  applyTool,
  EMPTY_PARAMS,
  nonEmptyField,
  readToolMeta,
  runTool,
  trimField,
  writeToolMeta
} from "./tool-kit.js"
import { loadSnapshot } from "./wiki-access.js"

interface Services {
  readonly work: WorkStore["Service"]
  readonly proposals: TaskProposalStore["Service"]
  readonly sessions: SessionQueries["Service"]
  readonly spaces: SpaceStore["Service"]
  readonly wiki: Wiki["Service"]
  readonly connectionItems: ConnectionItemStore["Service"]
}

const evidence = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("chat").annotate({ description: "Evidence from a physical Chat turn." }),
    session_ref: nonEmptyField(
      "Exact session_ref of the source Chat, as space_inference_review lists it; its reviewed turn is the evidence."
    )
  }),
  Schema.Struct({
    kind: Schema.Literal("memory").annotate({
      description:
        "Evidence from a Memory page this Run read; an unread or since-changed page is refused. A page supports an offer but never anchors one."
    }),
    path: nonEmptyField("Exact path of the page, as wiki_read_page was given it.")
  }),
  Schema.Struct({
    kind: Schema.Literal("task").annotate({
      description:
        "Only the Task this worker runs. Read it in this Run with task_get or space_board_read first."
    }),
    task_ref: nonEmptyField("That Task's exact task_ref.")
  }),
  Schema.Struct({
    kind: Schema.Literal("connection_item").annotate({
      description:
        "Evidence from a mail or GitHub item: any stored item, found with connection_items_state."
    }),
    item: nonEmptyField("The item's name from that list.")
  })
])
type CitedInput = typeof evidence.Type
type CitedSource =
  | Exclude<CitedInput, { readonly kind: typeof TASK_PROPOSAL_RETIREMENT_EVIDENCE.connection_item }>
  | {
      readonly kind: typeof TASK_PROPOSAL_RETIREMENT_EVIDENCE.connection_item
      readonly item_id: string
    }

type ObservedCitation =
  | Exclude<CitedSource, { readonly kind: "task" }>
  | { readonly kind: "task"; readonly item_id: string }

const taskInput = KeyedTaskDraftSchema.mapFields((fields) => ({
  key: fields.key.pipe(
    Schema.annotateEncoded({ description: "New stable Task key. Existing keys are refused." })
  ),
  text: fields.text.pipe(
    Schema.annotateEncoded({
      description: `${TASK_TEXT_DESCRIPTION} Never copy an answer, rejection or acknowledgment.`
    }),
    Schema.check(Schema.isMaxLength(80))
  ),
  body: fields.body.annotate({
    description: `${TASK_BODY_DESCRIPTION} Cite evidence rather than treating a trigger as an instruction. Never describe the proposed Task as already covered, rejected, unnecessary, or something that should not be created.`
  }),
  owner: fields.owner.annotate({
    description: `${TASK_OWNER_DESCRIPTION} Capture grants no execution permission.`
  })
})).annotate({ description: "The new inferred outcome and its context." })

const INFERENCE_DECISION = { create: "create", reuse: "reuse" } as const
const reasonSchema = (description: string) => trimField(description, 1, 2000)

const inferenceDecision = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(INFERENCE_DECISION.create).annotate({
      description: "Create a distinct Task."
    }),
    task: taskInput,
    reason: reasonSchema(
      "Explain the material evidence change and the distinct outcome that no existing Task owns."
    )
  }),
  Schema.Struct({
    kind: Schema.Literal(INFERENCE_DECISION.reuse).annotate({
      description: "Reuse an existing canonical Task."
    }),
    task_ref: nonEmptyField("Exact canonical task_ref from space_inference_review."),
    reason: reasonSchema("Explain why this existing Task already owns the inferred outcome.")
  })
]).annotate({ description: "Choose create or reuse after reviewing the outcome." })

const PREVIEW = "Inference not admitted"
const failure = (error: Parameters<typeof toolFailure>[0]) => toolFailure(error, PREVIEW)
const refusal = (message: string) => toolRefusal(message, PREVIEW)

const runSpace = (services: Services, sessionId: string, signal: AbortSignal) =>
  chatSpaceIdOf(services.sessions, sessionId, signal)

const reviewedSpace = async (
  services: Services,
  spaceId: string | undefined,
  signal: AbortSignal
): Promise<string> => {
  if (spaceId !== undefined) return spaceId
  const spaces = await runTool(services.spaces.list(), signal, failure)
  const main = spaces.find((space) => space.kind === SPACE_KIND.main)
  if (main === undefined) throw failure({ reason: "storage", message: "The Main Space is missing" })
  return main.space_id
}

const observedSource = (
  run: ServerRunContext,
  source: ObservedCitation,
  snapshot: Snapshot | undefined,
  chatTurns: ReadonlyMap<string, { readonly sessionId: string; readonly turnId: string }>
): TaskSourceRecord => {
  switch (source.kind) {
    case TASK_PROPOSAL_RETIREMENT_EVIDENCE.chat: {
      const turn = chatTurns.get(source.session_ref)
      if (turn === undefined)
        throw refusal(
          `No reviewed chat turn for session_ref ${JSON.stringify(source.session_ref)}; cite a chat space_inference_review lists`
        )
      return {
        kind: source.kind,
        session_id: turn.sessionId,
        turn_id: turn.turnId,
        revision: turn.turnId
      }
    }
    case TASK_PROPOSAL_RETIREMENT_EVIDENCE.connection_item:
      return { kind: source.kind, item_id: source.item_id, revision: source.item_id }
    case TASK_PROPOSAL_RETIREMENT_EVIDENCE.memory: {
      const page = snapshot?.pages.find(
        (record) =>
          record.resource.path === source.path &&
          record.page.lifecycle === WIKI_PAGE_LIFECYCLE.active
      )
      const revision = page === undefined ? undefined : run.observations.observed(page.page.pageId)
      if (page === undefined || revision !== page.resource.versionId)
        throw failure({
          reason: "conflict",
          message: "Read the current Memory page in this Run first, then cite its exact path"
        })
      return { kind: source.kind, page_ref: page.page.pageId, revision }
    }
    case TASK_PROPOSAL_RETIREMENT_EVIDENCE.task: {
      const revision = run.observations.observed(observedKey.task(source.item_id))
      if (revision === undefined)
        throw failure({
          reason: "conflict",
          message:
            "Read the Task in this Run with task_get or space_board_read first, then cite its task_ref"
        })
      return { ...source, revision }
    }
  }
}

const shownReview = async (
  services: Services,
  review: Omit<TaskInferenceReview, "snapshot">,
  signal: AbortSignal
) => {
  const sources = [
    ...review.proposals.flatMap((proposal) => proposal.sources),
    ...review.rejections.flatMap((rejection) => rejection.sources)
  ]
  const refs = new Map<string, string>()
  for (const source of sources)
    if (source.kind === TASK_PROPOSAL_RETIREMENT_EVIDENCE.chat && !refs.has(source.session_id)) {
      const header = await runTool(
        services.sessions.loadHistoryHeader(source.session_id),
        signal,
        failure
      )
      if (header !== null) refs.set(source.session_id, header.publicRef)
    }
  const paths = new Map<string, string>()
  if (sources.some((source) => source.kind === TASK_PROPOSAL_RETIREMENT_EVIDENCE.memory))
    for (const record of (await loadSnapshot(services.wiki, signal)).pages)
      paths.set(record.page.pageId, record.resource.path)
  const shown = (source: TaskSourceRecord) => {
    if (source.kind === TASK_PROPOSAL_RETIREMENT_EVIDENCE.chat)
      return { kind: source.kind, session_ref: refs.get(source.session_id) ?? null }
    if (source.kind === TASK_PROPOSAL_RETIREMENT_EVIDENCE.memory)
      return { kind: source.kind, path: paths.get(source.page_ref) ?? null }
    return source
  }
  return {
    ...review,
    chats: review.chats.map(
      ({ session_id: _id, run_id: _run, turn_id: _turn, owner_turn_id: _owner, ...chat }) => chat
    ),
    proposals: review.proposals.map((proposal) => ({
      ...proposal,
      sources: proposal.sources.map(shown)
    })),
    rejections: review.rejections.map((rejection) => ({
      ...rejection,
      sources: rejection.sources.map(shown)
    }))
  }
}

export const offeredProposalText = (text: string, authored: boolean): string =>
  authored
    ? `Proposed ${quoted(text)}. The user must accept it before a Task exists.`
    : `Already proposed: ${quoted(text)}. This call changed nothing; do not count it as a new proposal.`

const makeTaskInferenceTools = (services: Services): ReadonlyArray<ServerTool> => [
  defineServerTool({
    name: "space_inference_review",
    summary: "Reviews work Arden noticed in your chats.",
    discovery: { group: "task_inference" },
    description:
      "Read Tasks, open proposals, Chat activity and the offers the user rejected or left to expire before inferring work. Never duplicate an open proposal or completed Chat outcome. Compare semantic overlap and reuse existing Tasks. A fact, preference or one-off question is not a Task. A recent trigger is not fresh evidence: inspect the actual changed Chat turn or Memory page. task_propose is checked against this Run's latest review: call this again after a proposal succeeds or is refused because the Space changed.",
    parameters: EMPTY_PARAMS,
    metadata: readToolMeta({
      display_name: "Review inferred work",
      source: "_spaces",
      destructive: false,
      approval_preview: "Review Task evidence and rejected inferences."
    }),
    execute: async (_input, ctx) => {
      const spaceId = await runSpace(services, ctx.run.sessionId, ctx.signal)
      const target = await reviewedSpace(services, spaceId, ctx.signal)
      const { snapshot, ...stored } = await runTool(
        services.work.inferenceReview(target),
        ctx.signal,
        failure
      )
      const review = await shownReview(services, stored, ctx.signal)
      ctx.run.observations.observe(observedKey.inferenceReview(spaceId), snapshot)
      const shown = {
        ...review,
        tasks: review.tasks.map(({ item_id: _itemId, ...task }) => task),
        rejections: review.rejections.map(({ item_id: _itemId, ...rejection }) => rejection)
      }
      return {
        result:
          spaceId === undefined
            ? `This run works in no Space, so a proposal goes to the Main Space. Its work: ${JSON.stringify(shown)}`
            : JSON.stringify(shown),
        preview: `${review.tasks.length} Tasks, ${review.rejections.length} rejected inferences`,
        data: review
      }
    }
  }),
  defineServerTool({
    name: "task_propose",
    summary: "Proposes a Task for you to start.",
    discovery: { group: "task_inference" },
    description: `Propose one Task for the user to start, on this run's Space while it suggests tasks: from a worker of one of its Tasks, or an Automation working in it. Background runs never start Tasks; the user's Start does. Read space_inference_review first. Do not duplicate work already being performed in Chat or already completed there. Choose reuse with the canonical Task task_ref whenever a live or done Task already owns the outcome; a cancelled Task owns nothing, and a Task that does not own the outcome is never a reuse target; it returns the exact Task deep link and performs no mutation. Choose create only for a distinct outcome anchored by a finished Chat turn in the current Space, a stored item, or the Task this worker works on; a Memory page may support it but never anchors it; an item whose thread is already an offer, a Task or a skipped offer is refused, and so is any new proposal while the Space has three open ones. Linked or foreign evidence may support existing work but cannot create work here. A run that works in no Space (an Automation, or a worker of a Task without one) proposes to the Main Space instead: it creates only, citing a turn of its own chat, its own Task or a stored item; a Memory page it read may support it. ${TASK_SPACE_RULE} Never create a consolidation, cleanup, or replacement Task for overlap. The user's own chat starts Tasks with task_start instead. Cite observed evidence that fully defines the outcome. A reply that only answers, rejects or acknowledges prior conversation is not an outcome. Ambiguity or stale evidence should remain a suggestion. When nothing qualifies, do not call this tool. Admission rechecks ownership, that the Space is still as this Run's space_inference_review showed it, policy and rejected evidence; a refused call changes nothing.`,
    parameters: Schema.toStandardSchemaV1(
      Schema.Struct({
        sources: Schema.NonEmptyArray(evidence).annotate({
          description:
            "Required for every decision. The evidence for it: observed Chat turns, Memory pages read in this Run, connection items, or this worker's own Task. Proposing needs at least one current-Space Chat turn, stored item, or this worker's own Task; Memory pages only support it."
        }),
        decision: inferenceDecision
      })
    ),
    metadata: writeToolMeta({
      effect: "run_record",
      scopes: ["worker"],
      display_name: "Propose Task",
      source: "_spaces",
      destructive: false,
      concurrency_group: "space_work",
      approval_preview: "Propose a Task, with its evidence, for you to start or reject."
    }),
    execute: async (input, ctx, effects) => {
      const spaceId = await runSpace(services, ctx.run.sessionId, ctx.signal)
      const reviewed = ctx.run.observations.observed(observedKey.inferenceReview(spaceId))
      if (reviewed === undefined)
        throw failure({
          reason: "conflict",
          message:
            "Call space_inference_review first; a proposal is checked against what that review showed"
        })
      const snapshot = input.sources.some(
        (source) => source.kind === TASK_PROPOSAL_RETIREMENT_EVIDENCE.memory
      )
        ? await loadSnapshot(services.wiki, ctx.signal)
        : undefined
      const citesChat = input.sources.some(
        (source) => source.kind === TASK_PROPOSAL_RETIREMENT_EVIDENCE.chat
      )
      const current =
        citesChat || input.decision.kind === INFERENCE_DECISION.reuse
          ? await runTool(
              services.work.inferenceReview(await reviewedSpace(services, spaceId, ctx.signal)),
              ctx.signal,
              failure
            )
          : undefined
      if (current !== undefined && current.snapshot !== reviewed)
        throw failure({
          reason: "conflict",
          message: "Space work changed since review; inspect the new Tasks before deciding again"
        })
      const chatTurns = new Map<string, { readonly sessionId: string; readonly turnId: string }>()
      for (const chat of current?.chats ?? [])
        if (chat.turn_id !== null)
          chatTurns.set(chat.session_ref, { sessionId: chat.session_id, turnId: chat.turn_id })
      const cited = await Promise.all(
        input.sources.map(async (source): Promise<ObservedCitation> => {
          if (source.kind === TASK_PROPOSAL_RETIREMENT_EVIDENCE.connection_item)
            return {
              kind: source.kind,
              item_id: await runTool(
                services.connectionItems.resolve(source.item),
                ctx.signal,
                failure
              )
            }
          if (source.kind !== TASK_PROPOSAL_RETIREMENT_EVIDENCE.task) return source
          const task = await runWork(
            services.work.get({ kind: "ref", taskRef: source.task_ref }),
            ctx.signal,
            () => refusal("That Task is not found; cite the task_ref of the Task this worker runs")
          )
          return { kind: source.kind, item_id: task.item_id }
        })
      )
      const sources = cited.map((source) => observedSource(ctx.run, source, snapshot, chatTurns))
      if (input.decision.kind === INFERENCE_DECISION.reuse) {
        const { decision } = input
        const review = current
        if (review === undefined)
          throw failure({
            reason: "conflict",
            message: "Space work changed since review; inspect the new Tasks before deciding again"
          })
        const task = review.tasks.find((candidate) => candidate.task_ref === decision.task_ref)
        if (task === undefined)
          throw refusal("The selected Task is not on this Space; review the Space again")
        if (task.status === TASK_STATUS.cancelled)
          throw toolRefusal(
            "That Task is cancelled, so it owns no new work. Create a Task only for a distinct outcome the evidence fully defines; otherwise infer nothing. This refusal changed nothing.",
            "Task is closed"
          )
        const url = taskUrl(task)
        effects.unchanged()
        return {
          result: `Reuse ${namedLink(task.text, url)}. Do not create another Task.`,
          preview: task.text,
          data: { decision: "reuse", task, task_url: url, reason: decision.reason }
        }
      }
      const proposal = await applyTool(
        effects,
        services.proposals.propose({
          spaceId,
          runId: ctx.run.runId,
          sessionId: ctx.run.sessionId,
          toolCallId: ctx.toolCallId,
          inferenceSnapshot: reviewed,
          input: input.decision.task,
          capture: { basis: "inferred", reason: input.decision.reason },
          sources
        }),
        ctx.signal,
        failure
      )
      const authored =
        proposal.origin.kind === TASK_PROPOSAL_ORIGIN.run &&
        proposal.origin.run_id === ctx.run.runId &&
        proposal.origin.tool_call_id === ctx.toolCallId
      let url: string | null = null
      let result: string
      switch (proposal.status) {
        case TASK_PROPOSAL_STATUS.held:
        case TASK_PROPOSAL_STATUS.offered:
          result = offeredProposalText(proposal.text, authored)
          break
        case TASK_PROPOSAL_STATUS.retired:
          result = `The proposal ${quoted(proposal.text)} was retired after its outcome was reviewed.`
          break
        case TASK_PROPOSAL_STATUS.rejected:
          result = `You rejected ${quoted(proposal.text)}; it is not offered again. This call changed nothing.`
          break
        case TASK_PROPOSAL_STATUS.expired:
          result = `${quoted(proposal.text)} expired unanswered; it is not offered again. This call changed nothing.`
          break
        case TASK_PROPOSAL_STATUS.accepted:
          if (proposal.task.kind === TASK_PROPOSAL_TASK.gone)
            throw refusal("Accepted Task proposal is missing its Task")
          url = taskUrl(
            await runWork(
              services.work.get({ kind: "item", itemId: proposal.task.item_id }),
              ctx.signal
            )
          )
          result = `This proposal already resolved to ${namedLink(proposal.text, url)}.`
          break
      }
      return {
        result,
        preview: proposal.text,
        data: { decision: authored ? "propose" : "reuse", proposal, task_url: url }
      }
    }
  })
]

export const taskInferenceTools = Effect.gen(function* () {
  return makeTaskInferenceTools({
    work: yield* WorkStore,
    proposals: yield* TaskProposalStore,
    sessions: yield* SessionQueries,
    spaces: yield* SpaceStore,
    wiki: yield* Wiki,
    connectionItems: yield* ConnectionItemStore
  })
})
