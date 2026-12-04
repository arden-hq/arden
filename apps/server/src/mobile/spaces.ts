import {
  AUTOMATION_ROW,
  INTERACTION_PREVIEW,
  QUESTION_ANSWER_ROW,
  previewLine,
  type HistoryMessage
} from "@arden-hq/protocol/chat"
import { MOBILE_ASK, type MobileAsk, type MobileSpaces } from "@arden-hq/protocol/mobile"
import {
  SESSION_PRESENTATION,
  SESSION_PRESENTATION_ROLE,
  SESSION_RUN,
  SESSION_TYPE,
  type SessionListItem
} from "@arden-hq/protocol/sessions"
import type { SpaceSummary } from "@arden-hq/protocol/spaces"
import { chatName, isSystemRun, SPACE_ASK, SPACE_TONE, spaceState } from "@arden-hq/protocol/views"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { nameText, runIsActive } from "../sessions/session-states.js"

type MobileSpace = MobileSpaces["spaces"][number]
type MobileLooseChat = MobileSpaces["loose"][number]

export const isSpaceHome = (session: SessionListItem): boolean =>
  session.presentation.kind === SESSION_PRESENTATION.conversation &&
  session.presentation.role === SESSION_PRESENTATION_ROLE.space

const isWorking = (session: SessionListItem): boolean =>
  !isSystemRun(session.presentation) && runIsActive(session.run)

export function latestSpacePreview(messages: ReadonlyArray<HistoryMessage>): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message === undefined) continue
    if (message.role === ROLE.assistant) {
      const line = previewLine(message.content)
      if (line !== null) return line
      continue
    }
    if (message.role === ROLE.user) {
      if (message.question_answer.kind !== QUESTION_ANSWER_ROW.none) continue
      const line = previewLine(message.content)
      if (line !== null) return line
      continue
    }
    if (message.role === ROLE.interaction) {
      let text = message.content
      if (message.automation.kind === AUTOMATION_ROW.automation) text = message.automation.prompt
      else if (message.preview.kind === INTERACTION_PREVIEW.previewed) text = message.preview.text
      const line = previewLine(text)
      if (line !== null) return line
    }
  }
  return undefined
}

const latestSpaceActivity = (
  chats: ReadonlyArray<SessionListItem>,
  home: SessionListItem | undefined
): string | undefined => {
  const populated = chats.filter((chat) => chat.message_count > 0)
  let source: ReadonlyArray<SessionListItem> = populated
  if (source.length === 0) source = home === undefined ? chats : [home]
  let newest: string | undefined
  for (const chat of source) {
    if (newest === undefined || chat.last_activity > newest) newest = chat.last_activity
  }
  return newest
}

export function mobileSpace({
  space,
  chats,
  live,
  asks,
  latestPreview
}: {
  readonly space: SpaceSummary
  readonly chats: ReadonlyArray<SessionListItem>
  readonly live: ReadonlyArray<SessionListItem>
  readonly asks: ReadonlyArray<MobileAsk>
  readonly latestPreview?: string | undefined
}): MobileSpace {
  const { tone, ask } = spaceState({
    working: live.some(isWorking),
    asks: asks.map((item) => {
      const text = item.kind === MOBILE_ASK.question ? item.prompt : item.title
      return previewLine(text) ?? text
    })
  })
  const home = chats.find(isSpaceHome)
  const homeId = home?.session_id
  const updatedAt = latestSpaceActivity(chats, home)
  const preview = latestPreview === undefined ? null : previewLine(latestPreview)
  return {
    id: space.key,
    name: space.title,
    conversation:
      homeId === undefined ? { kind: "unopened" } : { kind: "opened", session_id: homeId },
    state_line:
      tone === SPACE_TONE.asks && ask.kind === SPACE_ASK.waiting
        ? { tone, text: ask.text, more: ask.more }
        : { tone, text: "", more: 0 },
    has_unread: chats.some((chat) => chat.has_unread),
    updated_at: updatedAt === undefined ? { kind: "none" } : { kind: "at", at: updatedAt },
    preview: preview === null ? { kind: "none" } : { kind: "line", text: preview }
  }
}

export function looseChats(sessions: ReadonlyArray<SessionListItem>): MobileLooseChat[] {
  return sessions
    .filter(
      (session) =>
        session.presentation.kind === SESSION_PRESENTATION.conversation &&
        session.session_type !== SESSION_TYPE.channel &&
        !isSpaceHome(session)
    )
    .map((session) => ({
      session_id: session.session_id,
      title: chatName(nameText(session.name)),
      has_unread: session.has_unread,
      run:
        session.run.kind === SESSION_RUN.none
          ? { kind: "unrun" }
          : { kind: "run", status: session.run.status },
      working: isWorking(session),
      updated_at: session.last_activity
    }))
}
