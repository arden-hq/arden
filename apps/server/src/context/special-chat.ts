import { Option, Schema } from "effect"
import { PROMPTS } from "../prompts/catalog.js"
import { renderPromptSection } from "../prompts/format.js"

export const SPECIAL_CHAT_KIND = {
  onboarding: "onboarding",
  aside: "aside"
} as const

type SpecialChatKind = (typeof SPECIAL_CHAT_KIND)[keyof typeof SPECIAL_CHAT_KIND]

export interface SpecialChat {
  readonly kind: SpecialChatKind
  readonly context: string
}

const MarkSchema = Schema.Struct({ at: Schema.String })
const marked = (value: unknown): boolean =>
  Option.isSome(Schema.decodeUnknownOption(MarkSchema)(value))

export const readSpecialChat = (
  metadata: Readonly<Record<string, unknown>>
): SpecialChat | undefined => {
  if (marked(metadata["aside"]))
    return {
      kind: SPECIAL_CHAT_KIND.aside,
      context: renderPromptSection("Aside", PROMPTS.aside)
    }
  if (marked(metadata["onboarding"]))
    return {
      kind: SPECIAL_CHAT_KIND.onboarding,
      context: renderPromptSection("Getting started", PROMPTS.onboarding)
    }
  return undefined
}
