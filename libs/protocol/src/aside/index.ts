export const ASIDE_AUDIO_MODE = {
  mic: "mic",
  both: "both"
} as const

export type AsideAudioMode = (typeof ASIDE_AUDIO_MODE)[keyof typeof ASIDE_AUDIO_MODE]

export const ASIDE_CHANNEL = {
  me: "me",
  them: "them"
} as const

export type AsideChannel = (typeof ASIDE_CHANNEL)[keyof typeof ASIDE_CHANNEL]

export const ASIDE_LISTEN_STATE = {
  off: "off",
  listening: "listening",
  stopped: "stopped"
} as const

export type AsideListenState = (typeof ASIDE_LISTEN_STATE)[keyof typeof ASIDE_LISTEN_STATE]

export const ASIDE_FINISH_ACTION = {
  save: "save",
  resume: "resume",
  discard: "discard"
} as const

export type AsideFinishAction = (typeof ASIDE_FINISH_ACTION)[keyof typeof ASIDE_FINISH_ACTION]

export const ASIDE_IMAGE_KIND = {
  none: "none",
  image: "image"
} as const

export interface AsideImageData {
  readonly media_type: "image/jpeg" | "image/png"
  readonly data: string
}

export type AsideImageField =
  | { readonly kind: typeof ASIDE_IMAGE_KIND.none }
  | {
      readonly kind: typeof ASIDE_IMAGE_KIND.image
      readonly media_type: "image/jpeg" | "image/png"
      readonly data: string
    }

export const ASIDE_SESSION_LINK = {
  none: "none",
  session: "session"
} as const

export type AsideSessionLink =
  | { readonly kind: typeof ASIDE_SESSION_LINK.none }
  | { readonly kind: typeof ASIDE_SESSION_LINK.session; readonly session_id: string }

export type AsideStatus =
  | {
      readonly state: typeof ASIDE_LISTEN_STATE.off
      readonly has_api_key: boolean
      readonly has_session: boolean
      readonly jobs: readonly string[]
    }
  | {
      readonly state: typeof ASIDE_LISTEN_STATE.listening | typeof ASIDE_LISTEN_STATE.stopped
      readonly mode: AsideAudioMode
      readonly note: string
      readonly has_api_key: boolean
      readonly has_session: boolean
      readonly jobs: readonly string[]
      readonly me_lines: number
      readonly them_lines: number
      readonly started_at: number
      readonly duration_sec: number
      readonly error: string
    }

export interface AsideTranscriptLine {
  readonly seq: number
  readonly at_ms: number
  readonly channel: AsideChannel
  readonly text: string
  readonly partial: boolean
}

export type AsideLiveEvent =
  | {
      readonly kind: "vad"
      readonly channel: AsideChannel | "hold"
      readonly active: boolean
      readonly prob: number
    }
  | {
      readonly kind: "transcript"
      readonly lines: readonly AsideTranscriptLine[]
    }
  | {
      readonly kind: "hold-transcript"
      readonly text: string
    }
  | {
      readonly kind: "answer-delta"
      readonly delta: string
    }

export interface AsideAskResponse {
  readonly answer: string
  readonly session: AsideSessionLink
  readonly used: readonly string[]
  readonly jobs: readonly string[]
  readonly latency_ms: number
  readonly handed_off: boolean
}

export interface AsideStopResponse {
  readonly state: typeof ASIDE_LISTEN_STATE.stopped
  readonly lines: number
  readonly duration_sec: number
}

export interface AsideFinishResponse {
  readonly state: AsideListenState
  readonly session: AsideSessionLink
  readonly saved: boolean
}
