import { sha256Hex } from "@arden-hq/std/hash"
import { SESSION_TYPE } from "@arden-hq/protocol/sessions"
import { Effect, Schema } from "effect"
import { readSpecialChat, SPECIAL_CHAT_KIND } from "../context/special-chat.js"
import { ACTOR, takesAnswersMidRun } from "../execution/authority.js"
import { FocusChoiceStore } from "../persistence/focus-choices/store.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { itemPage, taskFileHref, taskFileRef, WorkStore } from "../persistence/work/store.js"
import { QUESTION_ASKED_EXTRA } from "../persistence/transcript/delivered-messages.js"
import {
  AskUserParametersSchema,
  PermissionOfferParametersSchema,
  askUserQuestion,
  permissionRequest,
  questionData
} from "./ask-user-input.js"
import { appliedReceipt, inChatTarget } from "./call-receipt.js"
import { defineServerTool, type ServerTool } from "./define.js"
import { OFFER_OUTCOME } from "./permission-offer.js"
import type { ServerRunContext } from "./run-context.js"
import { namedLink, taskUrl } from "./task-handle.js"
import { STORE_REASON } from "../persistence/errors.js"
import { toolFailure, toolRefusal } from "./tool-failure.js"
import {
  applyTool,
  EMPTY_PARAMS,
  nonEmptyField,
  params,
  readToolMeta,
  runEffect,
  runTool,
  strField,
  trimField,
  writeToolMeta
} from "./tool-kit.js"

interface WorkToolServices {
  readonly work: WorkStore["Service"]
  readonly sessions: SessionQueries["Service"]
  readonly focusChoices: FocusChoiceStore["Service"]
}

const BringBackParametersSchema = Schema.Struct({
  thread_ref: nonEmptyField("The thread_ref of the moved thread, from the Threads context.")
})

const thisChat = (
  services: WorkToolServices,
  run: Pick<ServerRunContext, "sessionId">
): Promise<{ readonly publicRef: string } | undefined> =>
  runEffect(
    services.sessions.loadHistoryHeader(run.sessionId).pipe(
      Effect.map((header) => header ?? undefined),
      Effect.orElseSucceed(() => undefined)
    )
  )

const DEFAULT_TASK_QUESTION_TIMEOUT_SECONDS = 180

const makeWorkTools = (services: WorkToolServices): ReadonlyArray<ServerTool> => [
  defineServerTool({
    name: "ask_user",
    summary: "Asks you a question and waits for your answer.",
    discovery: "always_loaded",
    description:
      'Ask one specific question in everyday language. Ordinary chat questions block by default; Task questions automatically continue independent work after 180 seconds while keeping the card open for a late reply. Add timeout with an optional first-choice fallback for work you already have authority to do; never treat silence as approval or permission. Ask for the concrete action or decision itself — "Reconnect Gmail for tim@example.com?", "Sign in to LinkedIn in the in-app browser, then answer Done" — never describe your own state ("I need some input"). When the answers are choices, the question names them: "Send the draft, or keep editing?", not "Still want this?"; put why you ask in detail. Keep answer labels short and concrete, such as \'Describe the task\' rather than \'Provide the specific objective\'. For a review or action on something outside the card, detail must include the actual material or a direct Markdown link labeled for the action. Reuse an exact destination returned by a tool; never ask the user to find the item or link only to its parent Task when a file link exists. The question stays open after this Run ends, in Chat, Task peek and the Inbox; a Task is optional. Never say where its card sits ("above", "below"). Do not poll or repeat the question. This records a question, never an approval to perform an external action; to offer a lasting permission change, use permission_offer.',
    parameters: Schema.toStandardSchemaV1(AskUserParametersSchema),
    metadata: writeToolMeta({
      effect: "run_record",
      scopes: ["worker", "read_only", "reports", "browser", "agent_research", "agent_code"],
      display_name: "Ask you",
      source: "_spaces",
      destructive: false,
      concurrency_group: "space_work",
      approval_preview: "Ask a question in this conversation."
    }),
    execute: async (input, ctx, effects) => {
      const { content, focusTarget } = askUserQuestion(input)
      const first = content.choices[0]
      if (input.timeout?.fallback !== undefined && first === undefined)
        throw toolRefusal("A choice fallback timer needs an explicit first choice")
      const chat = await runEffect(
        services.sessions.loadHeaderSnapshot(ctx.run.sessionId).pipe(
          Effect.map((session) => ({
            onboarding:
              session !== null &&
              readSpecialChat(session.metadata)?.kind === SPECIAL_CHAT_KIND.onboarding,
            agentChat: session?.header.sessionType === SESSION_TYPE.agent,
            header: session?.header
          })),
          Effect.orElseSucceed(() => ({ onboarding: false, agentChat: false, header: undefined }))
        ),
        ctx.signal
      )
      const timeout = (() => {
        if (input.timeout !== undefined) {
          if (input.timeout.fallback !== undefined && first !== undefined)
            return { seconds: input.timeout.seconds ?? 120, fallbackChoiceId: first.id }
          return {
            seconds: input.timeout.seconds ?? DEFAULT_TASK_QUESTION_TIMEOUT_SECONDS,
            fallbackChoiceId: null
          }
        }
        if (
          focusTarget === undefined &&
          !chat.onboarding &&
          ctx.run.authority.owns.task_item_id !== null
        )
          return { seconds: DEFAULT_TASK_QUESTION_TIMEOUT_SECONDS, fallbackChoiceId: null }
        return undefined
      })()
      const question = await applyTool(
        effects,
        services.work.askQuestion({
          runId: ctx.run.runId,
          toolCallId: ctx.toolCallId,
          content,
          ...(timeout === undefined ? {} : { timeout }),
          ...(focusTarget === undefined ? {} : { focusTarget })
        }),
        ctx.signal,
        "Question not asked"
      )
      const waitingNote = (() => {
        if (timeout !== undefined) {
          if (timeout.fallbackChoiceId !== null)
            return `If no answer arrives within ${timeout.seconds} seconds, your first-choice fallback resumes this work under existing authority. Do independent work or end this Run while waiting. Do not poll, repeat the question, or treat silence as consent.`
          return `If no answer arrives within ${timeout.seconds} seconds, this work resumes without the answer while the question card stays open for a late reply. Do independent work or end this Run while waiting. Do not poll, repeat the question, or treat silence as consent.`
        }
        if (focusTarget !== undefined)
          return "Wait for the user's choice: end this turn now without sending another message and do no work on the thread. Continue here, or any message the user types here, ends the wait: the thread's work then goes on in this chat in that turn, beside whatever else the message asks. The other chat, if chosen, receives the user's message and answers it there."
        return takesAnswersMidRun(ctx.run.authority.actor, chat.agentChat)
          ? "Continue independent work — if the user answers while you work, the answer arrives at your next step — or end this Run while waiting for the answer."
          : "Continue independent work, or end this Run while waiting for the answer."
      })()
      return {
        result: chat.onboarding
          ? `Asked. The card is showing. End your turn now without sending another message; an answer or Skip starts the next turn.`
          : `Asked. The user sees it as a card in Chat; never say where it sits ("above", "below") — call it the question, or name the choice. ${waitingNote}`,
        preview: question.content.prompt,
        data: questionData(question),
        message_extras: { [QUESTION_ASKED_EXTRA]: question.question_id },
        host: appliedReceipt(
          ctx,
          inChatTarget({
            resourceRef: `question:${question.question_id}`,
            title: question.content.prompt,
            chat: chat.header
          })
        )
      }
    }
  }),
  defineServerTool({
    name: "permission_offer",
    summary: "Offers you a lasting permission change to approve.",
    discovery: { group: "arden_settings" },
    description:
      'Offer the person a lasting permission change after they say, in their own message in this turn, what you may or may not do ("you can call GitHub when you want", "you can always upload my CV", "stop asking me about clicks", "all granted"). When their words name what and whether, offer it at once; ask only what they left out with ask_user. Offer in any approval mode: a rule holds for every chat of its Space or everywhere. The card names the change and where it holds, and only their tap saves it, so never say it is saved before they answer. The offer does not wait: carry on with the work, and their answer arrives at your next step. If the offer is refused, say so; never ask a plain question in its place, since a plain answer saves nothing. Read rules with permissions_read before changing or removing one.',
    parameters: Schema.toStandardSchemaV1(PermissionOfferParametersSchema),
    metadata: writeToolMeta({
      effect: "run_record",
      display_name: "Offer permission",
      source: "_spaces",
      destructive: false,
      concurrency_group: "space_work",
      approval_preview: "Offer a permission change in this conversation."
    }),
    execute: async (input, ctx, effects) => {
      const offered = await ctx.run.offerPermission({
        toolCallId: ctx.toolCallId,
        request: permissionRequest(input.permission)
      })
      if (offered.kind !== OFFER_OUTCOME.offered)
        return {
          result: `No card shown. ${offered.kind === OFFER_OUTCOME.refused ? offered.reason : "Nothing to offer."}`,
          preview: "No permission offered"
        }
      effects.applied()
      return {
        result: `Offered: ${offered.prompt}. The user sees it as a card in Chat; only their tap saves it, so do not say it is saved. Carry on with the work; their answer arrives at your next step.`,
        preview: `Offered: ${offered.prompt}`,
        host: appliedReceipt(
          ctx,
          inChatTarget({
            resourceRef: `question:${offered.questionId}`,
            title: offered.prompt,
            chat: await thisChat(services, ctx.run)
          })
        )
      }
    }
  }),
  defineServerTool({
    name: "permissions_read",
    summary: "Reads what Arden may do without asking here.",
    discovery: { group: "arden_settings" },
    description:
      "Read this chat's approval mode, the permission rules it follows (its Space's list and Everywhere, with each rule's id), and the tools whose own check still asks for some calls in this mode whatever the rules say. Call it before you tell the user what a mode or rule covers, and before you offer to change or remove a rule. Works only in the user's own chat.",
    parameters: EMPTY_PARAMS,
    metadata: readToolMeta({
      display_name: "Read Permissions",
      approval_preview: "Read this chat's permissions.",
      source: "_system"
    }),
    execute: async (_input, ctx) => {
      if (ctx.run.authority.actor.kind !== ACTOR.person)
        throw toolRefusal(
          "Only the person's own chat reads its permission rules. If a call is refused, say so in your report.",
          "Not available here"
        )
      const view = await ctx.run.readPermissions()
      return {
        result: JSON.stringify({
          approval_mode: view.mode,
          mode_set_by: view.modeSetBy,
          rules: view.rules,
          own_checks_still_ask: view.ownChecks
        }),
        preview: `${view.mode}, ${view.rules.length} rules`
      }
    }
  }),
  defineServerTool({
    name: "thread_bring_back",
    summary: "Brings a thread that moved to another chat back here.",
    discovery: { group: "sessions" },
    description:
      "Bring a thread that moved to another chat back into this chat, when the user asks to continue it here. thread_ref is the moved thread's name in the Threads context. The other chat stops working on it; continue the thread here afterwards. Never call it on your own initiative.",
    parameters: Schema.toStandardSchemaV1(BringBackParametersSchema),
    metadata: writeToolMeta({
      effect: "arden_db",
      display_name: "Bring thread back",
      source: "_spaces",
      destructive: false,
      idempotent: true,
      concurrency_group: "space_work",
      approval_preview: "Bring a thread back to this chat."
    }),
    execute: async (input, ctx, effects) => {
      await applyTool(
        effects,
        services.focusChoices.bringBack({
          threadRef: input.thread_ref,
          sessionId: ctx.run.sessionId,
          clientId: `bring-back:${ctx.run.runId}:${ctx.toolCallId}`
        }),
        ctx.signal,
        (error) => toolRefusal(error.message, "Thread not brought back")
      )
      const [threads, chat] = await Promise.all([
        runEffect(
          services.focusChoices.threads(ctx.run.sessionId).pipe(Effect.orElseSucceed(() => [])),
          ctx.signal
        ),
        thisChat(services, ctx.run)
      ])
      const thread = threads.find((record) => record.ref === input.thread_ref)
      return {
        result:
          "The thread is back in this chat; the other chat stopped working on it. Continue it here now.",
        preview: "Thread brought back",
        host: appliedReceipt(
          ctx,
          inChatTarget({
            resourceRef: `thread:${input.thread_ref}`,
            title: thread?.name ?? "Thread",
            chat
          })
        )
      }
    }
  })
]

export const workTools = Effect.gen(function* () {
  const work = yield* WorkStore
  return [
    ...makeWorkTools({
      work,
      sessions: yield* SessionQueries,
      focusChoices: yield* FocusChoiceStore
    }),
    taskSaveResultTool(work),
    taskMoveHereTool(work)
  ]
})

export const savedReportText = (input: {
  readonly name: string
  readonly ref: string
  readonly fileUrl: string
  readonly taskText: string
  readonly taskUrl: string
  readonly status: string
}): string =>
  `Saved ${namedLink(input.name, input.fileUrl)} in ${namedLink(input.taskText, input.taskUrl)}. Link the report as [report](${input.fileUrl}), never through the Task link. The Task remains ${input.status}; when the requested outcome is achieved, use completion evidence {"kind":"attachment","name":${JSON.stringify(input.ref)},"description":"what this file proves"}.`

const loadTaskItem = async (
  work: WorkStore["Service"],
  taskRef: string,
  signal: AbortSignal,
  missingMessage: string,
  failurePreview: string
) => {
  const record = await runTool(work.get({ kind: "ref", taskRef }), signal, (error) =>
    error.reason === STORE_REASON.not_found
      ? toolRefusal(missingMessage, "Task unavailable")
      : toolFailure(error, failurePreview)
  )
  const page = await runTool(work.page(itemPage(record.item_id)), signal, failurePreview)
  const task = page.items.find((item) => item.item_id === record.item_id)
  if (task === undefined) throw toolRefusal(missingMessage, "Task unavailable")
  return { page, task }
}

const taskSaveResultTool = (work: WorkStore["Service"]): ServerTool =>
  defineServerTool({
    name: "task_save_result",
    summary: "Saves a Task’s report.",
    discovery: { group: "tasks" },
    description:
      "Save a named Markdown report in the Task's Files so the user can open the complete result. This works without a Local folder or permission to edit Memory. Save the actual deliverable here when no other authorized destination is available. This does not mark the Task done or claim that a requested external write succeeded. Cite the returned file ref as completion evidence. Repeating the same Task, name and content reuses the saved report.",
    parameters: params({
      task_ref: nonEmptyField(
        "Exact task_ref of the Task, the name in its link (arden:task/<task_ref>)."
      ),
      name: trimField(
        "Short descriptive Markdown filename, for example role-fit-brief.md.",
        1,
        255
      ),
      content: strField(
        "The complete Markdown deliverable, with named evidence links. Include limitations and remaining work.",
        1,
        500_000
      )
    }),
    metadata: writeToolMeta({
      effect: "arden_db",
      scopes: ["worker", "agent_research", "agent_code"],
      display_name: "Save Task report",
      source: "_spaces",
      destructive: false,
      concurrency_group: "space_work",
      approval_preview: "Save a report in this Task's Files."
    }),
    execute: async (input, ctx, effects) => {
      if (input.content.trim().length === 0)
        throw toolRefusal("The report must contain the actual result", "Empty report")
      const { page, task } = await loadTaskItem(
        work,
        input.task_ref,
        ctx.signal,
        "Task not found. Read the current Task before saving its report.",
        "Task report not saved"
      )
      const data = new TextEncoder().encode(input.content)
      const attachment = await runTool(
        work.createAttachment(
          { kind: "item", itemId: task.item_id },
          { name: input.name, media_type: "text/markdown", data },
          ctx.run.runId
        ),
        ctx.signal,
        "Task report not saved"
      )
      const saved = !page.attachments.some(
        (existing) => existing.attachment_id === attachment.attachment_id
      )
      if (saved) effects.applied()
      else effects.unchanged()
      const url = taskUrl(task)
      const fileUrl = taskFileHref(task.task_ref, attachment.attachment_id)
      return {
        result: savedReportText({
          name: attachment.name,
          ref: taskFileRef(attachment),
          fileUrl,
          taskText: task.text,
          taskUrl: url,
          status: task.status
        }),
        preview: attachment.name,
        data: {
          attachment_id: attachment.attachment_id,
          task_url: url,
          file_url: fileUrl,
          attachment
        },
        ...(saved
          ? {
              host: appliedReceipt(ctx, {
                kind: "versioned_resource",
                resourceRef: `task_file:${attachment.attachment_id}`,
                beforeVersion: "absent",
                afterVersion: sha256Hex(data),
                domain: "file",
                title: attachment.name,
                href: fileUrl
              })
            }
          : {})
      }
    }
  })

const taskMoveHereTool = (work: WorkStore["Service"]): ServerTool =>
  defineServerTool({
    name: "task_move_here",
    summary: "Moves a Task to this chat.",
    discovery: { group: "tasks" },
    description:
      "Move an existing Task to the current chat when the user asks for its updates, questions or results here instead of where it is. The Task then belongs to this chat: everything it asks or reports comes here, and it works here when it runs in a chat. It keeps its Space and keeps working as before. Mentioning or linking a Task is not a request to move it.",
    parameters: params({
      task_ref: nonEmptyField(
        "Exact task_ref of the existing Task, the name in its link (arden:task/<task_ref>)."
      )
    }),
    metadata: writeToolMeta({
      effect: "arden_db",
      display_name: "Move Task here",
      source: "_spaces",
      destructive: false,
      concurrency_group: "space_work",
      approval_preview: "Move the Task to this chat."
    }),
    execute: async (input, ctx, effects) => {
      const { task } = await loadTaskItem(
        work,
        input.task_ref,
        ctx.signal,
        "Read the current Task before moving it.",
        "Task not moved"
      )
      await applyTool(
        effects,
        work.moveToChat({ itemId: task.item_id, sessionId: ctx.run.sessionId }),
        ctx.signal,
        "Task not moved"
      )
      const url = taskUrl(task)
      return {
        result: `Moved ${namedLink(task.text, url)} to this chat.`,
        preview: "Task moved here",
        data: { task_url: url },
        host: appliedReceipt(ctx, {
          kind: "target",
          resourceRef: `task:${task.item_id}`,
          domain: "task",
          title: task.text,
          href: url
        })
      }
    }
  })
