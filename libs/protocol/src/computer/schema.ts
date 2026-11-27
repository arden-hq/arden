import { Schema } from "effect"

export const COMPUTER_PERMISSIONS = {
  idle: "idle",
  running: "running",
  granted: "granted",
  failed: "failed"
} as const
export const COMPUTER_INSTALLATION = {
  unsupported: "unsupported",
  disabled: "disabled",
  downloading: "downloading",
  verifying: "verifying",
  waiting: "waiting",
  installed: "installed",
  failed: "failed"
} as const
export const COMPUTER_APP = { unidentified: "unidentified", identified: "identified" } as const
export const COMPUTER_FEEDBACK = {
  unlocated: "unlocated",
  pointer: "pointer",
  target: "target"
} as const
export const COMPUTER_DELIVERY = {
  none: "none",
  background: "background",
  foreground: "foreground"
} as const
export const COMPUTER_OPERATION = { unlabelled: "unlabelled", labelled: "labelled" } as const
export const COMPUTER_PREVIEW = { empty: "empty", captured: "captured" } as const
export const COMPUTER_SESSION = { unclaimed: "unclaimed", claimed: "claimed" } as const
export const COMPUTER_MODE = { ready: "ready", paused: "paused" } as const
export const COMPUTER_ACTIVITY = { idle: "idle", observing: "observing", acting: "acting" } as const
export const COMPUTER_WINDOW = { untitled: "untitled", titled: "titled" } as const
export const COMPUTER_STEP = { look: "look", act: "act" } as const

export type ComputerPermissions =
  | {
      readonly kind:
        | typeof COMPUTER_PERMISSIONS.idle
        | typeof COMPUTER_PERMISSIONS.running
        | typeof COMPUTER_PERMISSIONS.granted
    }
  | { readonly kind: typeof COMPUTER_PERMISSIONS.failed; readonly message: string }

export type ComputerInstallation =
  | {
      readonly kind:
        | typeof COMPUTER_INSTALLATION.unsupported
        | typeof COMPUTER_INSTALLATION.disabled
        | typeof COMPUTER_INSTALLATION.verifying
        | typeof COMPUTER_INSTALLATION.waiting
        | typeof COMPUTER_INSTALLATION.installed
    }
  | {
      readonly kind: typeof COMPUTER_INSTALLATION.downloading
      readonly receivedBytes: number
      readonly totalBytes: number
    }
  | { readonly kind: typeof COMPUTER_INSTALLATION.failed; readonly message: string }

export interface ComputerSetup {
  readonly version: string
  readonly permissions: ComputerPermissions
  readonly installation: ComputerInstallation
}

interface FeedbackFrame {
  readonly width: number
  readonly height: number
}

export type ComputerFeedback =
  | { readonly kind: typeof COMPUTER_FEEDBACK.unlocated }
  | {
      readonly kind: typeof COMPUTER_FEEDBACK.pointer
      readonly id: string
      readonly frame: FeedbackFrame
      readonly x: number
      readonly y: number
    }
  | {
      readonly kind: typeof COMPUTER_FEEDBACK.target
      readonly id: string
      readonly frame: FeedbackFrame
      readonly x: number
      readonly y: number
      readonly width: number
      readonly height: number
    }

const ComputerAppSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(COMPUTER_APP.unidentified) }),
  Schema.Struct({
    kind: Schema.Literal(COMPUTER_APP.identified),
    name: Schema.String,
    icon: Schema.String
  })
])

export type ComputerOperation =
  | { readonly kind: typeof COMPUTER_OPERATION.unlabelled }
  | {
      readonly kind: typeof COMPUTER_OPERATION.labelled
      readonly label: string
      readonly delivery: (typeof COMPUTER_DELIVERY)[keyof typeof COMPUTER_DELIVERY]
      readonly feedback: ComputerFeedback
    }

type ComputerPreviewRef =
  | { readonly kind: typeof COMPUTER_PREVIEW.empty }
  | {
      readonly kind: typeof COMPUTER_PREVIEW.captured
      readonly id: string
      readonly captured_at: number
      readonly surface: string
    }

export type ComputerSession =
  | { readonly kind: typeof COMPUTER_SESSION.unclaimed }
  | {
      readonly kind: typeof COMPUTER_SESSION.claimed
      readonly session_id: string
      readonly target: string
      readonly application: ComputerApp
      readonly operation: ComputerOperation
      readonly preview: ComputerPreviewRef
    }

export interface ComputerStatus {
  readonly mode: ComputerMode
  readonly foreground_allowed: boolean
  readonly session: ComputerSession
  readonly activity: (typeof COMPUTER_ACTIVITY)[keyof typeof COMPUTER_ACTIVITY]
}

export interface ComputerFrameCapture {
  readonly id: string
  readonly session_id: string
  readonly captured_at: number
  readonly data_url: string
  readonly width: number
  readonly height: number
}

export type ComputerPreview =
  | { readonly kind: typeof COMPUTER_PREVIEW.empty }
  | ({ readonly kind: typeof COMPUTER_PREVIEW.captured } & ComputerFrameCapture)

const ComputerWindowSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(COMPUTER_WINDOW.untitled) }),
  Schema.Struct({ kind: Schema.Literal(COMPUTER_WINDOW.titled), title: Schema.String })
])

const ComputerFrameSchema = Schema.Struct({
  image: Schema.String,
  width: Schema.Number,
  height: Schema.Number,
  caption: Schema.String
})

export const ComputerStepSchema = Schema.Struct({
  kind: Schema.Literals(Object.values(COMPUTER_STEP)),
  title: Schema.String,
  app: ComputerAppSchema,
  window: ComputerWindowSchema,
  frames: Schema.Array(ComputerFrameSchema)
})
export type ComputerApp = typeof ComputerAppSchema.Type
export type ComputerMode = (typeof COMPUTER_MODE)[keyof typeof COMPUTER_MODE]
export type ComputerWindow = typeof ComputerWindowSchema.Type
export type ComputerFrame = typeof ComputerFrameSchema.Type
export type ComputerStep = typeof ComputerStepSchema.Type
