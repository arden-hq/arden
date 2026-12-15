import { Option, Schema } from "effect"
import { StoredThreadSchema } from "../persistence/sessions/thread.js"
import { PROMPTS } from "../prompts/catalog.js"
import { renderPromptSection } from "../prompts/format.js"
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
