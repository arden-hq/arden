import type { ComputerFeedback } from "@arden-hq/protocol/computer"
import { Schema } from "effect"

export const NATIVE_DELIVERY = { background: "background", foreground: "foreground" } as const
export type NativeDelivery = (typeof NATIVE_DELIVERY)[keyof typeof NATIVE_DELIVERY]

export const NATIVE_DRIVER_TOOL = {
  listApps: "list_apps",
  bringToFront: "bring_to_front",
  setValue: "set_value",
  invokeMenu: "invoke_menu",
  click: "click",
  typeText: "type_text",
  pressKey: "press_key",
  scroll: "scroll",
  drag: "drag"
} as const
type NativeDriverTool = (typeof NATIVE_DRIVER_TOOL)[keyof typeof NATIVE_DRIVER_TOOL]

export const NATIVE_BUTTON = { left: "left", right: "right", middle: "middle" } as const

const Id = Schema.Int.check(Schema.isGreaterThan(0))
const Token = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128))
const Coordinate = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))
const Modifiers = Schema.Array(Schema.Literals(["cmd", "shift", "alt", "ctrl"])).check(
  Schema.isMaxLength(4)
)
export const NativeTargetSchema = Schema.Struct({ pid: Id, window_id: Id })
export type NativeTarget = typeof NativeTargetSchema.Type

const desc = <S extends Schema.Top>(schema: S, description: string): S["Rebuild"] =>
  schema.annotate({ description })
const optDesc = <S extends Schema.Top>(
  schema: S,
  description: string
): Schema.optionalKey<S["Rebuild"]> => Schema.optionalKey(desc(schema, description))

const ActionFields = {
  target: desc(
    NativeTargetSchema,
    "Exact pid and window_id of the window to act on. It must match the observation's window."
  ),
  observation: desc(
    Token,
    "Observation ref from the latest computer_read state of this window. This call consumes it, even if the call fails."
  ),
  delivery: desc(
    Schema.Literals(Object.values(NATIVE_DELIVERY)),
    "background leaves the user's mouse and keyboard free. foreground visibly takes control and needs the user's grant for this chat unless foreground_allowed is true. activate, menu and drag take foreground only; set_value takes background only. A left pixel_click always runs as foreground."
  )
}
const PointerFields = {
  button: optDesc(
    Schema.Literals(Object.values(NATIVE_BUTTON)),
    "Mouse button for click, pixel_click and drag. Defaults to left."
  ),
  modifiers: optDesc(
    Modifiers,
    "Modifier keys held during click, pixel_click or drag (up to 4). A modified click needs foreground delivery."
  )
}
const CaptureField = desc(
  Token,
  "capture_id from the same observation. Read it with screenshot=true so you see the image the coordinates refer to. Used by pixel_click and drag."
)
const ElementTokenField = desc(Token, "element_token from the observation's elements.")

export const NativeAxActions = {
  AXPress: "press",
  AXShowMenu: "show_menu",
  AXPick: "pick",
  AXConfirm: "confirm",
  AXCancel: "cancel",
  AXOpen: "open"
} as const
export type NativeAxAction = (typeof NativeAxActions)[keyof typeof NativeAxActions]

export const NATIVE_ACTION = {
  set_value: "set_value",
  activate: "activate",
  click: "click",
  menu: "menu",
  type: "type",
  key: "key",
  scroll: "scroll",
  pixel_click: "pixel_click",
  drag: "drag"
} as const

export const NativeActionSchema = Schema.Union([
  Schema.Struct({
    ...ActionFields,
    action: Schema.Literal(NATIVE_ACTION.set_value),
    delivery: Schema.Literal(NATIVE_DELIVERY.background),
    element: ElementTokenField,
    value: desc(
      Schema.String.check(Schema.isMaxLength(10_000)),
      "Complete new value for the element; it replaces the current content (up to 10,000 characters). Used by set_value."
    )
  }),
  Schema.Struct({
    ...ActionFields,
    action: Schema.Literal(NATIVE_ACTION.activate),
    delivery: Schema.Literal(NATIVE_DELIVERY.foreground)
  }),
  Schema.Struct({
    ...ActionFields,
    ...PointerFields,
    action: Schema.Literal(NATIVE_ACTION.click),
    element: ElementTokenField,
    ax_action: optDesc(
      Schema.Literals(Object.values(NativeAxActions)),
      "Accessibility action to invoke on the element, one listed in that element's actions. Used by click. The driver's default applies when omitted."
    )
  }),
  Schema.Struct({
    ...ActionFields,
    action: Schema.Literal(NATIVE_ACTION.menu),
    delivery: Schema.Literal(NATIVE_DELIVERY.foreground),
    path: desc(
      Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200))).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(16)
      ),
      'Menu titles from the menu bar down to the item to invoke, such as ["File", "Save"] (1-16 titles of 1-200 characters). Used by menu.'
    )
  }),
  Schema.Struct({
    ...ActionFields,
    action: Schema.Literal(NATIVE_ACTION.type),
    element: optDesc(
      Token,
      "element_token to type into, from the observation's elements. Defaults to the window's current focus."
    ),
    text: desc(
      Schema.String.check(Schema.isMaxLength(10_000)),
      "Text to type as keystrokes (up to 10,000 characters). Used by type."
    )
  }),
  Schema.Struct({
    ...ActionFields,
    action: Schema.Literal(NATIVE_ACTION.key),
    element: optDesc(
      Token,
      "element_token to send the key to, from the observation's elements. Defaults to the window's current focus."
    ),
    key: desc(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
      "Key to press, such as RETURN, TAB, DOWN or HOME (1-100 characters). Used by key."
    ),
    modifiers: optDesc(
      Modifiers,
      "Modifier keys held while the key is pressed (up to 4). Defaults to none."
    )
  }),
  Schema.Struct({
    ...ActionFields,
    action: Schema.Literal(NATIVE_ACTION.scroll),
    element: desc(
      Token,
      "element_token of the element to scroll, from the observation's elements."
    ),
    direction: desc(
      Schema.Literals(["up", "down", "left", "right"]),
      "Scroll direction. Used by scroll."
    ),
    amount: desc(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 })),
      "How far to scroll, in the unit set by by (1-20). Used by scroll."
    ),
    by: desc(Schema.Literals(["line", "page"]), "Unit of amount. Used by scroll.")
  }),
  Schema.Struct({
    ...ActionFields,
    ...PointerFields,
    action: Schema.Literal(NATIVE_ACTION.pixel_click),
    capture: CaptureField,
    x: desc(
      Coordinate,
      "Click x in screenshot pixels from the left edge, never desktop frame coordinates. Used by pixel_click."
    ),
    y: desc(
      Coordinate,
      "Click y in screenshot pixels from the top edge, never desktop frame coordinates. Used by pixel_click."
    ),
    count: optDesc(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 })),
      "Number of clicks (1-3). Used by pixel_click. The driver's default applies when omitted."
    )
  }),
  Schema.Struct({
    ...ActionFields,
    ...PointerFields,
    action: Schema.Literal(NATIVE_ACTION.drag),
    delivery: Schema.Literal(NATIVE_DELIVERY.foreground),
    capture: CaptureField,
    from_x: desc(Coordinate, "Drag start x in screenshot pixels from the left edge. Used by drag."),
    from_y: desc(Coordinate, "Drag start y in screenshot pixels from the top edge. Used by drag."),
    to_x: desc(Coordinate, "Drag end x in screenshot pixels from the left edge. Used by drag."),
    to_y: desc(Coordinate, "Drag end y in screenshot pixels from the top edge. Used by drag."),
    duration_ms: optDesc(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10_000 })),
      "Drag duration in milliseconds (0-10,000). Used by drag. The driver's default applies when omitted."
    )
  })
])
export type NativeAction = typeof NativeActionSchema.Type

export interface NativeObservation {
  readonly owner: string
  readonly label: string
  readonly app: string | undefined
  readonly window: string | undefined
  readonly elements: ReadonlyMap<string, string>
  readonly target: NativeTarget
  readonly snapshot: string | undefined
  readonly capture: string | undefined
  readonly visual: NativeVisual | undefined
}

export class NativeObservations {
  readonly #entries = new Map<string, NativeObservation>()

  remember(reference: string, observation: NativeObservation): void {
    this.forget(observation.target)
    if (this.#entries.size >= 64) this.#entries.clear()
    this.#entries.set(reference, observation)
  }

  forget(target: NativeTarget): void {
    for (const [reference, observation] of this.#entries) {
      if (
        observation.target.pid === target.pid &&
        observation.target.window_id === target.window_id
      ) {
        this.#entries.delete(reference)
      }
    }
  }

  clear(): void {
    this.#entries.clear()
  }

  peek(owner: string, reference: string): NativeObservation | undefined {
    const observation = this.#entries.get(reference)
    return observation?.owner === owner ? observation : undefined
  }

  consume(owner: string, action: NativeAction): NativeObservation {
    const observation = this.#entries.get(action.observation)
    if (
      observation === undefined ||
      observation.owner !== owner ||
      observation.target.pid !== action.target.pid ||
      observation.target.window_id !== action.target.window_id
    ) {
      throw new Error("Fresh observation of this exact window is required")
    }
    this.#entries.delete(action.observation)
    if (action.action === NATIVE_ACTION.activate || action.action === NATIVE_ACTION.menu)
      return observation
    if (action.action === NATIVE_ACTION.pixel_click || action.action === NATIVE_ACTION.drag) {
      if (observation.capture === undefined || observation.capture !== action.capture) {
        throw new Error("Pixel input requires the capture returned by this observation")
      }
    } else if (
      action.element !== undefined &&
      (observation.snapshot === undefined ||
        !action.element.startsWith(`${observation.snapshot}:`) ||
        !/^s[0-9a-f]+:[0-9]+$/u.test(action.element))
    ) {
      throw new Error("Element token does not belong to this observation")
    }
    return observation
  }
}

const definedEntries = (
  entries: Readonly<Record<string, Schema.Json | undefined>>
): Record<string, Schema.Json> => {
  const out: Record<string, Schema.Json> = {}
  for (const [k, v] of Object.entries(entries)) {
    if (v !== undefined) out[k] = v
  }
  return out
}

export const nativeDriverAction = (
  action: NativeAction
): {
  readonly name: NativeDriverTool
  readonly args: Readonly<Record<string, Schema.Json>>
} => {
  const base = { ...action.target, delivery_mode: action.delivery }
  const pointer = (a: {
    readonly button?: string | undefined
    readonly modifiers?: ReadonlyArray<string> | undefined
  }) => ({
    button: a.button,
    modifier: a.modifiers === undefined ? undefined : [...a.modifiers]
  })
  switch (action.action) {
    case NATIVE_ACTION.activate:
      return { name: NATIVE_DRIVER_TOOL.bringToFront, args: { ...action.target } }
    case NATIVE_ACTION.set_value:
      return {
        name: NATIVE_DRIVER_TOOL.setValue,
        args: { ...action.target, element_token: action.element, value: action.value }
      }
    case NATIVE_ACTION.menu:
      return {
        name: NATIVE_DRIVER_TOOL.invokeMenu,
        args: { ...action.target, path: [...action.path] }
      }
    case NATIVE_ACTION.click:
      return {
        name: NATIVE_DRIVER_TOOL.click,
        args: definedEntries({
          ...base,
          element_token: action.element,
          action: action.ax_action,
          ...pointer(action)
        })
      }
    case NATIVE_ACTION.type:
      return {
        name: NATIVE_DRIVER_TOOL.typeText,
        args: definedEntries({ ...base, element_token: action.element, text: action.text })
      }
    case NATIVE_ACTION.key:
      return {
        name: NATIVE_DRIVER_TOOL.pressKey,
        args: definedEntries({
          ...base,
          element_token: action.element,
          key: action.key,
          modifiers: action.modifiers ?? []
        })
      }
    case NATIVE_ACTION.scroll:
      return {
        name: NATIVE_DRIVER_TOOL.scroll,
        args: {
          ...base,
          element_token: action.element,
          direction: action.direction,
          amount: action.amount,
          by: action.by
        }
      }
    case NATIVE_ACTION.pixel_click:
      return {
        name: NATIVE_DRIVER_TOOL.click,
        args: definedEntries({
          ...base,
          capture_id: action.capture,
          x: action.x,
          y: action.y,
          scope: "window",
          count: action.count,
          ...pointer(action)
        })
      }
    case NATIVE_ACTION.drag:
      return {
        name: NATIVE_DRIVER_TOOL.drag,
        args: definedEntries({
          ...base,
          scope: "window",
          from_x: action.from_x,
          from_y: action.from_y,
          to_x: action.to_x,
          to_y: action.to_y,
          duration_ms: action.duration_ms,
          ...pointer(action)
        })
      }
  }
}

const isWindowList = Schema.is(
  Schema.Struct({
    windows: Schema.Array(
      Schema.Struct({
        pid: Id,
        window_id: Id,
        on_current_space: Schema.NullOr(Schema.Boolean),
        is_on_screen: Schema.Boolean
      })
    )
  })
)

/** Cua 0.34 can report exact focus while the window remains off-Space.
 * Check live visibility before every effective foreground input, including
 * background left-pixel clicks. Never infer visibility from activation success.
 * Attached-sheet input is also limited: https://github.com/trycua/cua/pull/4551
 * Revalidate both cases against a signed driver update before relaxing this guard. */
export const requireForegroundWindow = (target: NativeTarget, listing: unknown): void => {
  if (
    !isWindowList(listing) ||
    !listing.windows.some(
      (window) =>
        window.pid === target.pid &&
        window.window_id === target.window_id &&
        window.on_current_space &&
        window.is_on_screen
    )
  ) {
    throw new Error(
      "Foreground input requires this exact window to be visible on the current macOS Space. Use the authorized activate action, then observe again."
    )
  }
}

export function nativeDelivery(action: NativeAction): NativeDelivery {
  if (
    action.action === NATIVE_ACTION.pixel_click &&
    (action.button ?? NATIVE_BUTTON.left) === NATIVE_BUTTON.left
  )
    return NATIVE_DELIVERY.foreground
  return action.delivery
}

const RectSchema = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  w: Schema.Number,
  h: Schema.Number
})

const Visual = Schema.Struct({
  screenshot_frame_valid: Schema.Literal(true),
  screenshot_width: Schema.Number.check(Schema.isGreaterThan(0)),
  screenshot_height: Schema.Number.check(Schema.isGreaterThan(0)),
  frame: Schema.optionalKey(RectSchema),
  elements: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        element_token: Schema.String,
        frame: Schema.optionalKey(RectSchema),
        screenshot_frame: Schema.optionalKey(RectSchema)
      })
    )
  )
})
const isVisual = Schema.is(Visual)
export type NativeVisual = Omit<typeof Visual.Type, "elements"> & {
  readonly elements: NonNullable<(typeof Visual.Type)["elements"]>
}

export type ComputerCursorEvent =
  | {
      readonly kind: "move"
      readonly x: number
      readonly y: number
      readonly label: string
      readonly click: boolean
    }
  | { readonly kind: "hide" }

export function nativeVisual(state: unknown): NativeVisual | undefined {
  if (!isVisual(state)) return undefined
  return {
    screenshot_frame_valid: true,
    screenshot_width: state.screenshot_width,
    screenshot_height: state.screenshot_height,
    ...(state.frame === undefined ? {} : { frame: state.frame }),
    elements: (state.elements ?? []).map(({ element_token, frame, screenshot_frame }) => ({
      element_token,
      ...(frame === undefined ? {} : { frame }),
      ...(screenshot_frame === undefined ? {} : { screenshot_frame })
    }))
  }
}

export function nativeDesktopPoint({
  action,
  visual
}: {
  action: NativeAction
  visual: NativeVisual | undefined
}): { readonly x: number; readonly y: number } | undefined {
  if (visual === undefined) return undefined
  const mapScreenshot = (sx: number, sy: number) => {
    const win = visual.frame
    if (win === undefined || win.w <= 0 || win.h <= 0) return undefined
    return {
      x: win.x + (sx / visual.screenshot_width) * win.w,
      y: win.y + (sy / visual.screenshot_height) * win.h
    }
  }
  if (action.action === NATIVE_ACTION.pixel_click) return mapScreenshot(action.x, action.y)
  if (action.action === NATIVE_ACTION.drag) return mapScreenshot(action.to_x, action.to_y)
  if (!("element" in action) || action.element === undefined) {
    const win = visual.frame
    return win !== undefined && win.w > 0 && win.h > 0
      ? { x: win.x + win.w / 2, y: win.y + win.h / 2 }
      : undefined
  }
  const entry = visual.elements.find((e) => e.element_token === action.element)
  if (entry?.frame !== undefined && entry.frame.w > 0 && entry.frame.h > 0) {
    return {
      x: entry.frame.x + entry.frame.w / 2,
      y: entry.frame.y + entry.frame.h / 2
    }
  }
  if (
    entry?.screenshot_frame !== undefined &&
    entry.screenshot_frame.w > 0 &&
    entry.screenshot_frame.h > 0
  ) {
    return mapScreenshot(
      entry.screenshot_frame.x + entry.screenshot_frame.w / 2,
      entry.screenshot_frame.y + entry.screenshot_frame.h / 2
    )
  }
  return undefined
}

const UNLOCATED: ComputerFeedback = { kind: "unlocated" }

export function nativeFeedback({
  action,
  visual
}: {
  action: NativeAction
  visual: NativeVisual | undefined
}): ComputerFeedback {
  if (visual === undefined) return UNLOCATED
  const frame = { width: visual.screenshot_width, height: visual.screenshot_height }
  const base = { id: action.observation, frame }
  if (action.action === NATIVE_ACTION.pixel_click)
    return { ...base, kind: "pointer", x: action.x, y: action.y }
  if (action.action === NATIVE_ACTION.drag)
    return { ...base, kind: "pointer", x: action.to_x, y: action.to_y }
  if (!("element" in action) || action.element === undefined) return UNLOCATED
  const rect = visual.elements.find((e) => e.element_token === action.element)?.screenshot_frame
  if (rect === undefined || rect.w <= 0 || rect.h <= 0) return UNLOCATED
  const x = Math.max(0, rect.x)
  const y = Math.max(0, rect.y)
  const width = Math.min(frame.width, rect.x + rect.w) - x
  const height = Math.min(frame.height, rect.y + rect.h) - y
  return width <= 0 || height <= 0 ? UNLOCATED : { ...base, kind: "target", x, y, width, height }
}

const segmentsOf = (bundle: string): ReadonlyArray<string> => bundle.split(".")

export const bundleName = (bundleId: string): string => segmentsOf(bundleId).at(-1) || bundleId

export const bundleWithin = (bundleId: string, family: string): boolean => {
  const parts = segmentsOf(bundleId.toLowerCase())
  return segmentsOf(family).every((part, index) => parts[index] === part)
}
