import {
  ASIDE_SESSION_LINK,
  type AsideAudioMode,
  type AsideChannel,
  type AsideImageData,
  type AsideSessionLink
} from "@arden-hq/protocol/aside"
import { Schema } from "effect"
import type { CredentialVault, SecureDocumentTarget } from "../credentials/vault.js"
import type { FireRedVadWeights } from "./firered-vad.js"

export const ASIDE_KEY_TARGET: SecureDocumentTarget = {
  documentKey: "aside-openai-key",
  binding: "aside-openai-key.v1"
}

export const KeyDocumentSchema = Schema.Struct({
  apiKey: Schema.NonEmptyString
})

export const ASIDE_ERROR_REASON = {
  missing_key: "missing_key",
  invalid_state: "invalid_state",
  upstream: "upstream",
  storage: "storage"
} as const

export class AsideError extends Schema.TaggedError<AsideError>()("AsideError", {
  reason: Schema.Literals(Object.values(ASIDE_ERROR_REASON)),
  message: Schema.String
}) {}

export interface ActiveAsideChat {
  readonly sessionId: string
  readonly sessionRef: string
  lastUsedAtMs: number
  noteInjected: boolean
}

export interface AsideStartInput {
  readonly mode: AsideAudioMode
  readonly note: string | undefined
}

export interface AsideAudioInput {
  readonly channel: AsideChannel
  readonly pcmBase64: string
  readonly sampleRate: 16_000 | 24_000
  readonly appName: string | undefined
  readonly windowTitle: string | undefined
}

export interface AsideAskInput {
  readonly prompt: string | undefined
  readonly image: AsideImageData | undefined
  readonly appName: string | undefined
  readonly windowTitle: string | undefined
  readonly handoff: boolean
}

export interface AsideVoiceAskInput {
  readonly pcmBase64: string
  readonly sampleRate: 16_000 | 24_000
  readonly image: AsideImageData | undefined
  readonly appName: string | undefined
  readonly windowTitle: string | undefined
  readonly handoff: boolean
}

export interface AsideHoldAudioInput {
  readonly pcmBase64: string
  readonly sampleRate: 16_000 | 24_000
}

export interface AsideHoldCommitInput {
  readonly image: AsideImageData | undefined
  readonly appName: string | undefined
  readonly windowTitle: string | undefined
  readonly handoff: boolean
}

export interface AsideServiceOptions {
  readonly vault?: CredentialVault | undefined
  readonly envApiKey?: string | undefined
  readonly vadWeights?: FireRedVadWeights | undefined
  readonly turnTimeoutMs?: number | undefined
  readonly now?: () => number
}

export const sessionLinkOf = (sessionId: string | undefined): AsideSessionLink =>
  sessionId === undefined
    ? { kind: ASIDE_SESSION_LINK.none }
    : { kind: ASIDE_SESSION_LINK.session, session_id: sessionId }

export const toChatImage = (
  image: AsideImageData
): { readonly mediaType: AsideImageData["media_type"]; readonly data: string } => ({
  mediaType: image.media_type,
  data: image.data
})

export const formatAsideTurnMessage = (input: {
  readonly note: string | undefined
  readonly deltaText: string
  readonly appLabel: string | undefined
  readonly prompt: string | undefined
  readonly hasImage: boolean
  readonly hasTranscriptEver: boolean
}): string => {
  const parts: string[] = []
  if (input.note !== undefined && input.note.trim() !== "") {
    parts.push(`<session_note>\n${input.note.trim()}\n</session_note>`)
  }
  if (input.deltaText !== "") {
    parts.push(`<transcript_delta>\n${input.deltaText}\n</transcript_delta>`)
  }
  if (input.appLabel !== undefined) {
    parts.push(`<window>${input.appLabel}</window>`)
  }
  const trimmedPrompt = input.prompt?.trim() ?? ""
  if (trimmedPrompt !== "") {
    parts.push(trimmedPrompt)
  } else if (input.deltaText !== "" || input.hasTranscriptEver) {
    parts.push(
      input.hasImage
        ? "Answer the latest question or sticking point directly using both the conversation and my screen. Give me the concrete answer, structure, or code to use right now — do not recap what they asked."
        : "Answer the latest question or sticking point directly. Give me the concrete answer, structure, or exact points to say right now — do not recap what they asked."
    )
  } else if (input.hasImage) {
    parts.push("Help directly with what is on my screen right now.")
  } else {
    parts.push("Quick status check.")
  }
  return parts.join("\n\n")
}
