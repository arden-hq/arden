import {
  APP_DESTINATION_REF_KIND,
  collectBareArdenRefs,
  linkBareArdenRefs
} from "@arden-hq/protocol/destinations"
import { answerBlockText } from "@arden-hq/answer-ui"
import {
  ACTOR_NAME,
  AGENT_RESULT_ROW,
  AUTOMATION_ROW,
  COMMUNICATION_ROW,
  FORWARDED_FROM,
  FROM_CHAT,
  INTERACTION_PREVIEW,
  PAGE_BOUNDS,
  QUESTION_ANSWER_ROW,
  RUNTIME_RUN,
  SENT_FROM,
  TOOL_CALL_STATUS,
  TOOL_DATA,
  UPDATE_ROW,
  answerBlockBodies,
  answerBlockLabel,
  previewLine,
  previewMarkup,
  replaceAnswerBlocks,
  splitAttachedFiles,
  withFileNames,
  type HistoryMessage,
  type HistoryResponse,
  type HistoryToolCall,
  type InteractionSender
} from "@arden-hq/protocol/chat"
import {
  MOBILE_CHAT_LINK,
  type MobileChatLink,
  type MobileConversation,
  type MobileConversationItem
} from "@arden-hq/protocol/mobile"
import { TOOL_TITLE, isActiveRunStatus } from "@arden-hq/protocol/runs"
import {
  VIEWED_TOOL,
  isCommandArrival,
  isCorrespondence,
  isInternalWorkMessage,
  isSenderArrival
} from "@arden-hq/protocol/views"
import {
  INTERACTION_KIND,
  INTERACTION_OUTCOME,
  INTERACTION_SOURCE,
  ROLE
} from "@arden-hq/std/message-vocabulary"
import type { JsonObject } from "../persistence/json.js"
import type { RunProgressRecord } from "../persistence/runs/queries.js"
import { addLinkKeys, ardenPlace, newLinkKeys, placeHome, type PhoneHome } from "./places.js"

type Page = Pick<MobileConversation, "items" | "live" | "before" | "latest_event_seq">
type MobileConversationHistory = Pick<HistoryResponse, "runtime" | "page"> & {
  readonly messages: ReadonlyArray<HistoryMessage>
}

export interface ConversationLookups {
  readonly sessionIds: ReadonlyMap<string, string>
  readonly taskPlaces: ReadonlyMap<string, PhoneHome>
  readonly spacePlaces: ReadonlyMap<string, PhoneHome>
  readonly names: ReadonlyMap<string, string>
  readonly savedBlocks?: ReadonlyMap<string, ReadonlyMap<number, JsonObject>>
}

const LINK = /\[([^\]]*)\]\(([^)\s]+)\)/g

export function conversationPage({
  history,
  progress,
  lookups = {
    sessionIds: new Map(),
    taskPlaces: new Map(),
    spacePlaces: new Map(),
    names: new Map()
  }
}: {
  readonly history: MobileConversationHistory
  readonly progress: RunProgressRecord | undefined
  readonly lookups?: ConversationLookups
}): Page {
  const active = history.runtime.active_run
  const running =
    active.kind === RUNTIME_RUN.active && isActiveRunStatus(active.run.status)
      ? active.run
      : undefined
  const items: MobileConversationItem[] = []
  const sentTo = new Map<string, Set<string>>()
  for (const message of history.messages) {
    items.push(...messageItems(message, lookups))
    for (const call of message.role === ROLE.assistant ? message.tool_calls : []) {
      const sent = sentItem(call, lookups)
      if (sent === undefined) continue
      const seen = sentTo.get(message.turn_id) ?? new Set<string>()
      const key = sent.chat.kind === MOBILE_CHAT_LINK.linked ? sent.chat.session_id : sent.title
      if (seen.has(key)) continue
      seen.add(key)
      sentTo.set(message.turn_id, seen)
      items.push(sent)
    }
  }
  return {
    items,
    live:
      running === undefined
        ? { kind: "idle" }
        : { kind: "running", text: liveText(progress), started_at: running.started_at },
    before:
      history.page.has_more_before && history.page.bounds.kind === PAGE_BOUNDS.bounded
        ? { kind: "earlier", cursor: history.page.bounds.before }
        : { kind: "beginning" },
    latest_event_seq: history.runtime.latest_event_seq
  }
}

export function conversationLookupKeys(history: MobileConversationHistory): {
  readonly refs: ReadonlyArray<string>
  readonly taskIds: ReadonlyArray<string>
  readonly spaceKeys: ReadonlyArray<string>
  readonly sessionIds: ReadonlyArray<string>
} {
  const keys = newLinkKeys()
  const sessionIds = new Set<string>()
  for (const message of history.messages) {
    if (internalWorkMessage(message)) continue
    for (const match of message.content.matchAll(LINK)) addLinkKeys(keys, match[2])
    for (const bare of collectBareArdenRefs(message.content)) addLinkKeys(keys, bare.href)
    const handoff = handoffOf(message)
    if (handoff !== undefined) sessionIds.add(handoff.session_id)
    if (message.role === ROLE.interaction && message.from.source === INTERACTION_SOURCE.agent)
      keys.refs.add(message.from.id)
    for (const call of message.role === ROLE.assistant ? message.tool_calls : []) {
      const send = sendOf(call)
      if (send !== undefined) keys.refs.add(send.ref)
    }
  }
  return {
    refs: [...keys.refs],
    taskIds: [...keys.taskIds],
    spaceKeys: [...keys.spaceKeys],
    sessionIds: [...sessionIds]
  }
}

function messageItems(
  message: HistoryMessage,
  lookups: ConversationLookups
): MobileConversationItem[] {
  const at = message.created_at
  if (message.role === ROLE.assistant) {
    const saved = lookups.savedBlocks?.get(message.message_id) ?? new Map<number, JsonObject>()
    const renderReply = (raw: string, offset: number): string =>
      phoneLinks(
        replaceAnswerBlocks(raw, (body, index) => {
          const rendered = answerBlockText(body, saved.get(index + offset) ?? {})
          return rendered.length > 0 ? rendered : answerBlockLabel(body)
        }),
        lookups
      )
    if (message.single_bubble && message.output_parts.length > 0) {
      const items: MobileConversationItem[] = []
      let textCount = 0
      let blockOffset = 0
      for (const part of message.output_parts) {
        if (part.type !== "text" || part.text.trim() === "") continue
        textCount += 1
        const id = textCount === 1 ? message.message_id : `${message.message_id}-text-${textCount}`
        items.push({ kind: "reply", id, markdown: renderReply(part.text, blockOffset) })
        blockOffset += answerBlockBodies(part.text).length
      }
      if (items.length > 0) return items
    }
    if (message.content.trim() === "") return []
    return [{ kind: "reply", id: message.message_id, markdown: renderReply(message.content, 0) }]
  }
  if (internalWorkMessage(message)) return []
  if (isForwarded(message)) return [userItem(message)]
  if (message.role === ROLE.user)
    return message.question_answer.kind === QUESTION_ANSWER_ROW.none ? [userItem(message)] : []
  if (message.role !== ROLE.interaction) return []
  if (message.automation.kind === AUTOMATION_ROW.automation) {
    return [
      {
        kind: "sender",
        id: message.message_id,
        sender: { kind: "automation", name: message.automation.name },
        preview: previewMarkup(message.automation.prompt) ?? "",
        body: message.automation.prompt,
        failed: false,
        at
      }
    ]
  }
  const handoff = handoffOf(message)
  if (handoff !== undefined) {
    const title = lookups.names.get(handoff.session_id)
    return [
      {
        kind: "handoff",
        id: message.message_id,
        from_session_id: handoff.session_id,
        from_title: title === undefined ? { kind: "unnamed" } : { kind: "named", title },
        markdown: phoneLinks(message.content, lookups),
        at
      }
    ]
  }
  if (!isSenderArrival(message) || isCorrespondence(message)) return []
  const preview =
    message.preview.kind === INTERACTION_PREVIEW.previewed ? message.preview.text.trim() : ""
  return [
    {
      kind: "sender",
      id: message.message_id,
      sender: senderOf(message, lookups),
      preview: previewMarkup(preview || message.content) ?? "",
      body: phoneLinks(message.content, lookups),
      failed:
        message.kind === INTERACTION_KIND.completion &&
        message.outcome !== INTERACTION_OUTCOME.completed &&
        message.outcome !== INTERACTION_OUTCOME.interrupted,
      at
    }
  ]
}

function userItem(message: HistoryMessage): MobileConversationItem {
  const sent = splitAttachedFiles(message.content)
  const quoted = message.reply_to[0]
  return {
    kind: "user",
    id: message.message_id,
    client: message.client,
    text: sent.text,
    photos: message.role === ROLE.user ? message.images.length : 0,
    files: sent.files.map((file) => file.name),
    reply_to:
      quoted === undefined
        ? { kind: "fresh" }
        : {
            kind: "quote",
            role: quoted.role,
            text: previewLine(withFileNames(quoted.content)) ?? quoted.content
          },
    sent_from: message.role === ROLE.user ? message.sent_from : { kind: SENT_FROM.typed }
  }
}

type SenderRow = Extract<MobileConversationItem, { readonly kind: "sender" }>["sender"]

const senderOf = (sender: InteractionSender, lookups: ConversationLookups): SenderRow => {
  const name =
    (sender.from.name.kind === ACTOR_NAME.named ? sender.from.name.text.trim() : "") ||
    sender.from.id
  if (isCommandArrival(sender)) return { kind: "command", name }
  if (sender.from.source === INTERACTION_SOURCE.workflow) return { kind: "workflow" }
  return { kind: "agent", name, chat: chatLink(lookups.sessionIds.get(sender.from.id)) }
}

const chatLink = (sessionId: string | undefined): MobileChatLink =>
  sessionId === undefined
    ? { kind: MOBILE_CHAT_LINK.unlinked }
    : { kind: MOBILE_CHAT_LINK.linked, session_id: sessionId }

const isForwarded = (message: HistoryMessage): boolean =>
  (message.role === ROLE.user || message.role === ROLE.interaction) &&
  message.forwarded_from.kind === FORWARDED_FROM.forwarded

const handoffOf = (
  message: HistoryMessage
): { readonly session_id: string; readonly session_ref: string } | undefined =>
  message.role === ROLE.interaction && message.from_chat.kind === FROM_CHAT.handedOver
    ? message.from_chat
    : undefined

const internalWorkMessage = (message: HistoryMessage): boolean =>
  isInternalWorkMessage({
    role: message.role,
    forwarded: isForwarded(message),
    carriesWork:
      message.role === ROLE.interaction &&
      (message.communication.kind !== COMMUNICATION_ROW.none ||
        message.update.kind !== UPDATE_ROW.none ||
        message.agent_result.kind !== AGENT_RESULT_ROW.none),
    sender:
      message.role === ROLE.interaction
        ? {
            kind: "attributed",
            sender: message,
            origin:
              message.from_chat.kind === FROM_CHAT.handedOver
                ? { kind: "from_chat", sessionRef: message.from_chat.session_ref }
                : { kind: "direct" }
          }
        : { kind: "unattributed" }
  })

function sendOf(call: HistoryToolCall): { ref: string; title: string } | undefined {
  if (
    call.name !== VIEWED_TOOL.session_send_message ||
    (call.status.kind === TOOL_CALL_STATUS.settled && call.status.is_error) ||
    call.data.kind !== TOOL_DATA.attached
  )
    return undefined
  const data = call.data.value
  const ref = "session_ref" in data ? data.session_ref : undefined
  if (typeof ref !== "string" || ref === "") return undefined
  const first: unknown =
    "source_refs" in data && Array.isArray(data.source_refs) ? data.source_refs[0] : undefined
  const title =
    typeof first === "object" &&
    first !== null &&
    "title" in first &&
    typeof first.title === "string"
      ? first.title.trim()
      : ""
  return { ref, title }
}

function sentItem(
  call: HistoryToolCall,
  lookups: ConversationLookups
): (MobileConversationItem & { kind: "sent" }) | undefined {
  const send = sendOf(call)
  if (send === undefined) return undefined
  const sessionId = lookups.sessionIds.get(send.ref)
  const title =
    (sessionId === undefined ? undefined : lookups.names.get(sessionId)) ??
    (send.title || "another chat")
  return { kind: "sent", id: call.id, chat: chatLink(sessionId), title }
}

const phoneLinks = (markdown: string, lookups: ConversationLookups): string => {
  const withBareLinked = linkBareArdenRefs(markdown, (destination) => {
    if (destination.kind === APP_DESTINATION_REF_KIND.session) {
      const sessionId = lookups.sessionIds.get(destination.session_ref)
      return sessionId === undefined ? undefined : lookups.names.get(sessionId)
    }
    return undefined
  })
  return withBareLinked.replace(LINK, (whole, words: string, target: string) => {
    if (/^(?:https?|mailto):/i.test(target)) return whole
    const place = ardenPlace(target)
    const home = place === undefined ? undefined : placeHome(place, lookups)
    if (home === undefined) return words
    return home.kind === "home" || home.id === undefined
      ? `[${words}](arden://home)`
      : `[${words}](arden://${home.kind}/${encodeURIComponent(home.id)})`
  })
}

function liveText(progress: RunProgressRecord | undefined): string {
  const tools = progress?.active_tools ?? []
  const titled = tools
    .flatMap((t) =>
      t.title.kind === TOOL_TITLE.titled && t.title.title.trim() !== "" ? [t.title.title] : []
    )
    .at(-1)
  if (titled !== undefined) return titled.trim()
  return tools.length > 0 ? "Working" : "Thinking"
}
