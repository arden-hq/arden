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

const ComputerPermissionsSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literals([
      COMPUTER_PERMISSIONS.idle,
      COMPUTER_PERMISSIONS.running,
      COMPUTER_PERMISSIONS.granted
    ])
  }),
  Schema.Struct({ kind: Schema.Literal(COMPUTER_PERMISSIONS.failed), message: Schema.String })
])

const ComputerInstallationSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literals([
      COMPUTER_INSTALLATION.unsupported,
      COMPUTER_INSTALLATION.disabled,
      COMPUTER_INSTALLATION.verifying,
      COMPUTER_INSTALLATION.waiting,
      COMPUTER_INSTALLATION.installed
    ])
  }),
  Schema.Struct({
    kind: Schema.Literal(COMPUTER_INSTALLATION.downloading),
    receivedBytes: Schema.Number,
    totalBytes: Schema.Number
  }),
  Schema.Struct({ kind: Schema.Literal(COMPUTER_INSTALLATION.failed), message: Schema.String })
])

export const ComputerSetupSchema = Schema.Struct({
  version: Schema.String,
  permissions: ComputerPermissionsSchema,
  installation: ComputerInstallationSchema
})

const FeedbackFrameSchema = Schema.Struct({ width: Schema.Number, height: Schema.Number })

const ComputerFeedbackSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(COMPUTER_FEEDBACK.unlocated) }),
  Schema.Struct({
    kind: Schema.Literal(COMPUTER_FEEDBACK.pointer),
    id: Schema.String,
    frame: FeedbackFrameSchema,
    x: Schema.Number,
    y: Schema.Number
  }),
  Schema.Struct({
    kind: Schema.Literal(COMPUTER_FEEDBACK.target),
    id: Schema.String,
    frame: FeedbackFrameSchema,
    x: Schema.Number,
    y: Schema.Number,
    width: Schema.Number,
    height: Schema.Number
  })
])

const ComputerAppSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(COMPUTER_APP.unidentified) }),
  Schema.Struct({
    kind: Schema.Literal(COMPUTER_APP.identified),
    name: Schema.String,
    icon: Schema.String
  })
])

const ComputerOperationSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(COMPUTER_OPERATION.unlabelled) }),
  Schema.Struct({
    kind: Schema.Literal(COMPUTER_OPERATION.labelled),
    label: Schema.String,
    delivery: Schema.Literals(Object.values(COMPUTER_DELIVERY)),
    feedback: ComputerFeedbackSchema
  })
])

const ComputerPreviewRefSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(COMPUTER_PREVIEW.empty) }),
  Schema.Struct({
    kind: Schema.Literal(COMPUTER_PREVIEW.captured),
    id: Schema.String,
    captured_at: Schema.Number,
    surface: Schema.String
  })
])

const ComputerSessionSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(COMPUTER_SESSION.unclaimed) }),
  Schema.Struct({
    kind: Schema.Literal(COMPUTER_SESSION.claimed),
    session_id: Schema.String,
    target: Schema.String,
    application: ComputerAppSchema,
    operation: ComputerOperationSchema,
    preview: ComputerPreviewRefSchema
  })
])

export const ComputerStatusSchema = Schema.Struct({
  mode: Schema.Literals(Object.values(COMPUTER_MODE)),
  foreground_allowed: Schema.Boolean,
  session: ComputerSessionSchema,
  activity: Schema.Literals(Object.values(COMPUTER_ACTIVITY))
})

const ComputerFrameCaptureSchema = Schema.Struct({
  id: Schema.String,
  session_id: Schema.String,
  captured_at: Schema.Number,
  data_url: Schema.String,
  width: Schema.Number,
  height: Schema.Number
})

export const ComputerPreviewSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(COMPUTER_PREVIEW.empty) }),
  Schema.Struct({
    kind: Schema.Literal(COMPUTER_PREVIEW.captured),
    ...ComputerFrameCaptureSchema.fields
  })
])

export type ComputerPermissions = typeof ComputerPermissionsSchema.Type
export type ComputerInstallation = typeof ComputerInstallationSchema.Type
export type ComputerSetup = typeof ComputerSetupSchema.Type
export type ComputerFeedback = typeof ComputerFeedbackSchema.Type
export type ComputerOperation = typeof ComputerOperationSchema.Type
export type ComputerSession = typeof ComputerSessionSchema.Type
export type ComputerStatus = typeof ComputerStatusSchema.Type
export type ComputerFrameCapture = typeof ComputerFrameCaptureSchema.Type
export type ComputerPreview = typeof ComputerPreviewSchema.Type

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
