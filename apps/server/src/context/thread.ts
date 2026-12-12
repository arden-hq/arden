import { THREAD_SIDE } from "../persistence/focus-choices/store.js"
import { THREAD_LOCATION } from "../persistence/focus-choices/thread-location.js"
import { utcStamp } from "@arden-hq/std/time"
import { Option, Schema } from "effect"
import { StoredThreadSchema } from "../persistence/sessions/thread.js"
import { PROMPTS } from "../prompts/catalog.js"
import { renderPromptSection } from "../prompts/format.js"
import type { ThreadRecord } from "../persistence/focus-choices/store.js"
import { chatHref } from "../sessions/chat-href.js"

export const renderThreadContext = (input: unknown): string | undefined => {
  const decoded = Schema.decodeUnknownOption(StoredThreadSchema)(input)
  if (Option.isNone(decoded)) return undefined
  const { source_session_ref, purpose, starts_with } = decoded.value
  return renderPromptSection(
    "Thread starting context",
    JSON.stringify({
      ...(source_session_ref === undefined
        ? {}
        : { source_chat: chatHref({ publicRef: source_session_ref }) }),
      purpose,
      starts_with,
      status: PROMPTS.threadStatus
    })
  )
}

const when = utcStamp
const link = (chat: { readonly ref: string; readonly name: string }): string =>
  `[${chat.name}](${chatHref({ publicRef: chat.ref })})`

const threadLine = (thread: ThreadRecord, canBringBack: boolean): string => {
  const name = `"${thread.name}"`
  const restore = canBringBack
    ? ` If the user asks to continue it here, call thread_bring_back with thread_ref "${thread.ref}".`
    : ""
  if (thread.side === THREAD_SIDE.source)
    return thread.location === THREAD_LOCATION.target
      ? `- ${name} moved to ${link(thread.target)} on ${when(thread.at)}: the user chose to continue it there. Its work happens there; answer questions about it by pointing there.${restore}`
      : `- ${name} was brought back here from ${link(thread.target)} on ${when(thread.at)}; it continues here.`
  return thread.location === THREAD_LOCATION.target
    ? `- ${name} moved here from ${link(thread.source)} on ${when(thread.at)}: the user chose this chat for it. A message from that chat is the user's own message, forwarded.`
    : `- ${name} went back to ${link(thread.source)} on ${when(thread.at)}; it continues there, not here.`
}

export const renderThreadLocations = (
  threads: ReadonlyArray<ThreadRecord>,
  canBringBack: boolean
): string | undefined =>
  threads.length === 0
    ? undefined
    : renderPromptSection(
        "Threads between chats",
        threads.map((thread) => threadLine(thread, canBringBack)).join("\n")
      )
