import type { BrowserScopeSnapshot } from "@arden-hq/protocol/browser-scope"
import { SessionQueries } from "../persistence/sessions/queries.js"
import type { ModelContentBlock } from "@arden-hq/loop"
import { Context, Effect, Layer, Schema } from "effect"

const opt = Schema.optionalKey
const bounded = (max: number, min = 1) =>
  Schema.String.check(Schema.isMinLength(min), Schema.isMaxLength(max))
const BoundedString = bounded(50_000)
const OriginSchema = bounded(2_048)
const NodeRefSchema = Schema.String.check(Schema.isPattern(/^@e[1-9][0-9]*$/u))
const MediaDataSchema = bounded(12_000_000)
const WaitTimeoutSchema = Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 60_000 }))
export const TabRefSchema = bounded(128)
export const ProfileRefSchema = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,63}$/u))
const RevisionSchema = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const MAX_UPLOAD_FILES = 10

export const SITE_PERMISSION = {
  camera: "camera",
  microphone: "microphone",
  location: "location"
} as const
export const SitePermissionSchema = Schema.Literals(Object.values(SITE_PERMISSION))
export type SitePermission = typeof SitePermissionSchema.Type
export const SitePermissionRequestRefSchema = Schema.String.check(
  Schema.isPattern(/^permission-[a-f0-9]{1,64}$/u)
)
export const SiteSecretNameSchema = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_]{0,47}$/u))
const CardIdSchema = Schema.String.check(Schema.isPattern(/^[0-9a-f]{24}$/u))
export const CardFillFieldSchema = Schema.Literals([
  "number",
  "expiry",
  "security_code",
  "name"
] as const)

export const BROWSER_TOOL = {
  tabs: "browser_tabs",
  open: "browser_open",
  close: "browser_close",
  snapshot: "browser_snapshot",
  screenshot: "browser_screenshot",
  act: "browser_act",
  steps: "browser_steps",
  wait: "browser_wait",
  procedureVerify: "browser_procedure_verify"
} as const
export type BrowserToolName = (typeof BROWSER_TOOL)[keyof typeof BROWSER_TOOL]

export const BROWSER_TARGET_KIND = {
  role: "role",
  text: "text",
  label: "label",
  placeholder: "placeholder",
  alt: "alt",
  title: "title",
  testid: "testid"
} as const
const BrowserTargetSchema = Schema.Struct({
  nodeRef: opt(NodeRefSchema),
  kind: opt(Schema.Literals(Object.values(BROWSER_TARGET_KIND))),
  value: opt(bounded(1_000)),
  name: opt(bounded(1_000)),
  exact: Schema.Boolean
})
const PointSchema = Schema.Struct({
  x: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThan(1)),
  y: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThan(1))
})

export const BROWSER_OPERATION = {
  pointer: "pointer",
  tabs: "tabs",
  open: "open",
  close: "close",
  snapshot: "snapshot",
  screenshot: "screenshot",
  target: "target",
  act: "act",
  steps: "steps",
  upload: "upload",
  wait: "wait",
  permission: "permission",
  site_secrets: "site_secrets",
  card_checkout: "card_checkout",
  card_frame: "card_frame"
} as const
export const BROWSER_AFTER_SETTLE = {
  none: "none",
  load: "load",
  auto: "auto"
} as const
export const AfterSnapshotSchema = Schema.Struct({
  mode: Schema.Literals(["interactive", "text"] as const),
  scope: opt(bounded(1_000)),
  depth: opt(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 20 }))),
  maxChars: Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 50_000 })),
  settle: opt(Schema.Literals(Object.values(BROWSER_AFTER_SETTLE))),
  fallbackUnscoped: opt(Schema.Boolean),
  previousUrl: opt(bounded(4_096))
})
export type AfterSnapshot = typeof AfterSnapshotSchema.Type
export const BROWSER_SNAPSHOT_MODE = { interactive: "interactive", text: "text" } as const
export const BROWSER_WAIT_CONDITION = {
  load: "load",
  url: "url",
  text: "text",
  element: "element",
  time: "time",
  download: "download"
} as const
export const BROWSER_DISPOSITION = { current: "current", new: "new" } as const
export const BROWSER_POINTER_ACTION = { click: "click", drag: "drag" } as const
export const BROWSER_ACT_ACTION = {
  click: "click",
  dblclick: "dblclick",
  hover: "hover",
  focus: "focus",
  fill: "fill",
  type: "type",
  press: "press",
  select: "select",
  check: "check",
  uncheck: "uncheck",
  scroll: "scroll"
} as const
export const SITE_PERMISSION_ANSWER = { once: "once", always: "always", deny: "deny" } as const

const PointerFields = {
  type: Schema.Literal(BROWSER_OPERATION.pointer),
  tabRef: TabRefSchema,
  profileRef: ProfileRefSchema,
  origin: BoundedString,
  screenshotRef: TabRefSchema
}
const ActionScopeFields = {
  tabRef: TabRefSchema,
  profileRef: ProfileRefSchema,
  origin: OriginSchema,
  expectedRevision: RevisionSchema
}
const BrowserStepItemSchema = Schema.Struct({
  action: Schema.Literals(Object.values(BROWSER_ACT_ACTION)),
  target: opt(BrowserTargetSchema),
  value: opt(Schema.String.check(Schema.isMaxLength(20_000))),
  values: opt(Schema.Array(bounded(20_000)).check(Schema.isMinLength(1), Schema.isMaxLength(100))),
  direction: opt(Schema.Literals(["up", "down", "left", "right"] as const)),
  amount: opt(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 })))
})
export type BrowserStepItem = typeof BrowserStepItemSchema.Type

const BrowserOperationSchema = Schema.Union([
  Schema.Struct({
    ...PointerFields,
    action: Schema.Literal(BROWSER_POINTER_ACTION.click),
    point: PointSchema
  }),
  Schema.Struct({
    ...PointerFields,
    action: Schema.Literal(BROWSER_POINTER_ACTION.drag),
    from: PointSchema,
    to: PointSchema
  }),
  Schema.Struct({ type: Schema.Literal(BROWSER_OPERATION.tabs) }),
  Schema.Struct({
    type: Schema.Literal(BROWSER_OPERATION.open),
    url: bounded(4_096),
    disposition: Schema.Literals(Object.values(BROWSER_DISPOSITION)),
    tabRef: opt(TabRefSchema),
    profileRef: ProfileRefSchema,
    after: opt(AfterSnapshotSchema),
    captureLearning: opt(Schema.Boolean)
  }),
  Schema.Struct({ type: Schema.Literal(BROWSER_OPERATION.close), tabRef: TabRefSchema }),
  Schema.Struct({
    type: Schema.Literal(BROWSER_OPERATION.snapshot),
    tabRef: TabRefSchema,
    mode: Schema.Literals(["interactive", "text"] as const),
    scope: opt(bounded(1_000)),
    depth: opt(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 20 }))),
    maxChars: Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 50_000 })),
    captureLearning: opt(Schema.Boolean)
  }),
  Schema.Struct({
    type: Schema.Literal(BROWSER_OPERATION.screenshot),
    tabRef: TabRefSchema,
    annotated: Schema.Boolean
  }),
  Schema.Struct({
    type: Schema.Literal(BROWSER_OPERATION.target),
    tabRef: TabRefSchema,
    nodeRef: NodeRefSchema,
    expectedRevision: opt(RevisionSchema)
  }),
  Schema.Struct({
    type: Schema.Literal(BROWSER_OPERATION.act),
    ...ActionScopeFields,
    action: Schema.Literals(Object.values(BROWSER_ACT_ACTION)),
    target: opt(BrowserTargetSchema),
    usernameTarget: opt(BrowserTargetSchema),
    value: opt(Schema.String.check(Schema.isMaxLength(20_000))),
    secret: opt(SiteSecretNameSchema),
    values: opt(
      Schema.Array(Schema.String.check(Schema.isMaxLength(20_000))).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(100)
      )
    ),
    direction: opt(Schema.Literals(["up", "down", "left", "right"] as const)),
    amount: opt(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 }))),
    after: opt(AfterSnapshotSchema),
    captureLearning: opt(Schema.Boolean)
  }),
  Schema.Struct({
    type: Schema.Literal(BROWSER_OPERATION.steps),
    ...ActionScopeFields,
    steps: Schema.Array(BrowserStepItemSchema).check(Schema.isMinLength(1), Schema.isMaxLength(20)),
    after: opt(AfterSnapshotSchema),
    captureLearning: opt(Schema.Boolean)
  }),
  Schema.Struct({
    type: Schema.Literal(BROWSER_OPERATION.upload),
    ...ActionScopeFields,
    nodeRef: NodeRefSchema,
    files: Schema.Array(bounded(4_096, 2)).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(MAX_UPLOAD_FILES)
    ),
    after: opt(AfterSnapshotSchema)
  }),
  Schema.Struct({
    type: Schema.Literal(BROWSER_OPERATION.wait),
    tabRef: TabRefSchema,
    condition: Schema.Literals(["load", "url", "text", "element", "time"] as const),
    value: bounded(4_096),
    timeoutMs: WaitTimeoutSchema,
    after: opt(AfterSnapshotSchema),
    captureLearning: opt(Schema.Boolean)
  }),
  Schema.Struct({
    type: Schema.Literal(BROWSER_OPERATION.permission),
    tabRef: TabRefSchema,
    requestRef: SitePermissionRequestRefSchema,
    origin: OriginSchema,
    permissions: Schema.Array(SitePermissionSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(3)
    ),
    answer: Schema.Literals(Object.values(SITE_PERMISSION_ANSWER))
  }),
  Schema.Struct({ type: Schema.Literal(BROWSER_OPERATION.site_secrets), origin: OriginSchema }),
  Schema.Struct({
    type: Schema.Literal(BROWSER_OPERATION.card_checkout),
    ...ActionScopeFields,
    card: CardIdSchema,
    fields: Schema.Array(
      Schema.Struct({ nodeRef: NodeRefSchema, field: CardFillFieldSchema })
    ).check(Schema.isMinLength(1), Schema.isMaxLength(6)),
    payRef: NodeRefSchema
  }),
  Schema.Struct({
    type: Schema.Literal(BROWSER_OPERATION.card_frame),
    tabRef: TabRefSchema,
    shop: OriginSchema,
    frame: OriginSchema
  }),
  Schema.Struct({
    type: Schema.Literal(BROWSER_OPERATION.wait),
    tabRef: TabRefSchema,
    condition: Schema.Literal("download"),
    timeoutMs: WaitTimeoutSchema
  })
])
type BrowserOperation = (typeof BrowserOperationSchema)["Type"]

const PAGE_CHANGING_OPERATIONS: ReadonlySet<BrowserOperation["type"]> = new Set([
  BROWSER_OPERATION.act,
  BROWSER_OPERATION.steps,
  BROWSER_OPERATION.upload,
  BROWSER_OPERATION.pointer
])

export const dispatchesPageChange = (operation: BrowserOperation): boolean =>
  PAGE_CHANGING_OPERATIONS.has(operation.type)

const ModelContentSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal("text"), text: BoundedString }),
  Schema.Struct({
    type: Schema.Literal("image"),
    media_type: Schema.Literal("image/png"),
    data: MediaDataSchema
  }),
  Schema.Struct({
    type: Schema.Literal("audio"),
    media_type: BoundedString,
    data: MediaDataSchema
  }),
  Schema.Struct({
    type: Schema.Literal("context"),
    content_type: BoundedString,
    content: Schema.optionalKey(Schema.NullOr(BoundedString)),
    metadata: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.String)))
  })
])

export const BrowserOutputSchema = Schema.Struct({
  result: Schema.String.check(Schema.isMaxLength(50_000)),
  preview: bounded(500),
  data: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  modelContent: Schema.optionalKey(Schema.Array(ModelContentSchema).check(Schema.isMaxLength(4))),
  observation: Schema.optionalKey(
    Schema.Struct({
      tabRef: TabRefSchema,
      revision: RevisionSchema,
      targets: Schema.Record(NodeRefSchema, Schema.String.check(Schema.isMaxLength(600)))
    })
  )
})
export interface BrowserOutput extends Omit<typeof BrowserOutputSchema.Type, "modelContent"> {
  readonly modelContent?: ReadonlyArray<ModelContentBlock>
}

export const BROWSER_ERROR_CODE = {
  unavailable: "browser_unavailable",
  invalidRequest: "invalid_browser_request",
  invalidTabRef: "invalid_tab_ref",
  navigationFailed: "browser_navigation_failed",
  snapshotFailed: "browser_snapshot_failed",
  screenshotFailed: "browser_screenshot_failed",
  snapshotRequired: "browser_snapshot_required",
  staleSnapshot: "stale_browser_snapshot",
  staleScope: "stale_browser_scope",
  grantMismatch: "browser_grant_mismatch",
  actionOutcomeUnknown: "browser_action_outcome_unknown",
  actionFailed: "browser_action_failed",
  waitFailed: "browser_wait_failed",
  cancelled: "browser_cancelled",
  internalError: "browser_internal_error"
} as const
export const BrowserErrorCodeSchema = Schema.Literals(Object.values(BROWSER_ERROR_CODE))
export type BrowserErrorCode = typeof BrowserErrorCodeSchema.Type

export class BrowserClientError extends Error {
  readonly code: BrowserErrorCode
  readonly retryable: boolean
  readonly outcomeUnknown: boolean

  constructor(input: {
    readonly code: BrowserErrorCode
    readonly message: string
    readonly retryable: boolean
    readonly outcomeUnknown: boolean
  }) {
    super(input.message)
    this.name = "BrowserClientError"
    this.code = input.code
    this.retryable = input.retryable
    this.outcomeUnknown = input.outcomeUnknown
  }
}

export interface BrowserRequest {
  readonly sessionId: string
  readonly operation: BrowserOperation
}
export interface ScopedBrowserRequest extends BrowserRequest {
  readonly scope: BrowserScopeSnapshot
}
export interface BrowserBroker {
  readonly request: (request: ScopedBrowserRequest, signal: AbortSignal) => Promise<BrowserOutput>
}

const clientError = (
  code: BrowserErrorCode,
  message: string,
  retryable = false,
  outcomeUnknown = false
): BrowserClientError => new BrowserClientError({ code, message, retryable, outcomeUnknown })

export class BrowserClient extends Context.Service<
  BrowserClient,
  {
    readonly execute: (
      request: BrowserRequest,
      signal: AbortSignal
    ) => Effect.Effect<BrowserOutput, BrowserClientError>
  }
>()("@arden-hq/server/browser/BrowserClient") {
  static readonly layer = (
    broker?: BrowserBroker
  ): Layer.Layer<BrowserClient, never, SessionQueries> =>
    Layer.effect(
      BrowserClient,
      Effect.gen(function* () {
        const sessions = yield* SessionQueries
        const execute = Effect.fn("BrowserClient.execute")(
          function* (request: BrowserRequest, signal: AbortSignal) {
            if (broker === undefined)
              return yield* Effect.fail(
                clientError(
                  "browser_unavailable",
                  "The integrated browser needs Arden Desktop. Open Arden and let its window load, then check browser_tabs. Use web_fetch for public page text when sufficient."
                )
              )
            const scope = yield* sessions
              .browserScope({ kind: "session", sessionId: request.sessionId })
              .pipe(
                Effect.mapError(() =>
                  clientError(
                    "browser_internal_error",
                    "Could not resolve this chat's browser",
                    true
                  )
                )
              )
            if (scope === undefined)
              return yield* Effect.fail(
                clientError("invalid_browser_request", "The browser's chat no longer exists")
              )
            return yield* Effect.tryPromise({
              try: () => broker.request({ ...request, scope }, signal),
              catch: (cause) => {
                if (cause instanceof BrowserClientError) return cause
                const action = dispatchesPageChange(request.operation)
                return clientError(
                  action ? "browser_action_outcome_unknown" : "browser_internal_error",
                  action
                    ? "Browser action failed without a confirmed outcome; inspect the page before another action"
                    : "Arden Desktop browser request failed",
                  !action,
                  action
                )
              }
            })
          },
          Effect.retry({
            times: 1,
            while: (error: BrowserClientError) =>
              error.code === BROWSER_ERROR_CODE.staleScope && !error.outcomeUnknown
          })
        )
        return BrowserClient.of({ execute })
      })
    )
}
