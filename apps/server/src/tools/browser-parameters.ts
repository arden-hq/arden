import { isWebProtocol } from "@arden-hq/std/url"
import { Schema, SchemaTransformation } from "effect"

import {
  BROWSER_ACT_ACTION,
  BROWSER_DISPOSITION,
  BROWSER_SNAPSHOT_MODE,
  BROWSER_TARGET_KIND,
  BROWSER_WAIT_CONDITION,
  ProfileRefSchema,
  SiteSecretNameSchema,
  TabRefSchema
} from "../browser/service.js"
import { textSelectFields } from "./text-select.js"
import {
  opt,
  optBool,
  optDesc,
  optInt as kitOptInt,
  optStr as kitOptStr,
  strField
} from "./tool-kit.js"

export const OriginSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2_048))
export const PAGE_AFTER_NONE = "none"

export const webUrl = (url: string): URL | undefined => {
  if (!URL.canParse(url)) return undefined
  const parsed = new URL(url)
  return isWebProtocol(parsed.protocol) ? parsed : undefined
}

export const atNodeRef = (nodeHandle: string): string =>
  nodeHandle.startsWith("@") ? nodeHandle : `@${nodeHandle}`

export const originIssues = (input: string): Array<Schema.FilterIssue> =>
  webUrl(input)?.origin === input
    ? []
    : [{ path: ["origin"], issue: "must be an exact HTTP origin without a path" }]

const str = (min: number, max: number, description: string) => strField(description, min, max)
const optStr = (min: number, max: number, description: string) => kitOptStr(description, min, max)
const optInt = (min: number, max: number, description: string) => kitOptInt(description, min, max)

export const nodeRefSchema = (
  description: string
): Schema.decodeTo<Schema.String, Schema.String, never, never> =>
  Schema.String.check(Schema.isPattern(/^@?e[1-9][0-9]*$/u))
    .annotate({ description })
    .pipe(
      Schema.decodeTo(
        Schema.String.check(Schema.isPattern(/^@e[1-9][0-9]*$/u)),
        SchemaTransformation.transform({ decode: atNodeRef, encode: (ref) => ref })
      )
    )

const TargetSchema = Schema.Struct({
  node_ref: opt(
    nodeRefSchema(
      "Element ref (@eN, or eN as the tree prints it) from the latest interactive snapshot of this tab: browser_snapshot or the page the last browser_act returned. Mutually exclusive with kind/value/name; an approved action execution consumes the snapshot."
    )
  ),
  kind: optDesc(
    Schema.Literals(["role", "text", "label", "placeholder", "alt", "title", "testid"]),
    "Semantic selector kind; requires value and is mutually exclusive with node_ref. Semantic targets support click, hover, fill, and check only."
  ),
  value: optStr(
    1,
    1_000,
    "Semantic selector value for kind; required with kind (1-1,000 characters)."
  ),
  name: optStr(
    1,
    1_000,
    "Optional accessible name used only with kind=role to disambiguate a target."
  ),
  exact: optBool("Whether semantic value/name matching is exact. Defaults to false.")
}).check(
  Schema.makeFilter((t) => {
    const issues: Array<Schema.FilterIssue> = []
    const semantic = t.kind !== undefined || t.value !== undefined || t.name !== undefined
    if ((t.node_ref !== undefined) === semantic)
      issues.push({ path: [], issue: "provide either node_ref or a semantic target" })
    if (semantic && (t.kind === undefined || t.value === undefined))
      issues.push({ path: [], issue: "semantic targets require kind and value" })
    if (t.kind !== BROWSER_TARGET_KIND.role && t.name !== undefined)
      issues.push({ path: ["name"], issue: "is available only for role targets" })
    return issues
  })
)

const ReadAfterSchema = Schema.Literals(["interactive", "text"]).annotate({
  description:
    "Set this whenever you plan to inspect the page right away: interactive (authorizes the next browser_act or browser_steps) or text. Omit it only when opening several tabs before reading them."
})

export const OpenParametersSchema = Schema.Struct({
  url: str(
    1,
    4_096,
    "URL to open or navigate to, or a local HTML file as a file: URL or absolute path (1-4,096 characters)."
  ),
  disposition: optDesc(
    Schema.Literals(Object.values(BROWSER_DISPOSITION)),
    "Open a new tab or navigate tab_ref in place. Defaults to new."
  ),
  tab_ref: optDesc(
    TabRefSchema,
    "Exact tab ref from browser_tabs. Required for disposition=current and unused for disposition=new."
  ),
  profile_ref: optDesc(
    ProfileRefSchema,
    "Profile for a new tab. Defaults to default; ignored for disposition=current."
  ),
  read: opt(ReadAfterSchema)
}).check(
  Schema.makeFilter((input) =>
    input.disposition === BROWSER_DISPOSITION.current && input.tab_ref === undefined
      ? [{ path: ["tab_ref"], issue: "is required when disposition is current" }]
      : []
  )
)

export const SnapshotParametersSchema = Schema.Struct({
  tab_ref: TabRefSchema.annotate({
    description: "Exact tab ref from browser_tabs or browser_open."
  }),
  mode: optDesc(
    Schema.Literals(Object.values(BROWSER_SNAPSHOT_MODE)),
    "interactive returns actionable @eN refs and authorizes one browser_act; text is read-only page text. Defaults to interactive."
  ),
  scope: optStr(
    1,
    1_000,
    "CSS selector that scopes an interactive snapshot. Invalid in text mode."
  ),
  depth: optInt(0, 20, "Interactive accessibility-tree depth from 0 to 20. Invalid in text mode."),
  max_chars: optInt(
    1_000,
    50_000,
    "Maximum returned snapshot characters (1,000-50,000). Defaults to 16,000, or 50,000 when grep is set."
  ),
  ...textSelectFields
}).check(
  Schema.makeFilter((input) =>
    (input.mode ?? BROWSER_SNAPSHOT_MODE.interactive) === BROWSER_SNAPSHOT_MODE.text &&
    (input.scope !== undefined || input.depth !== undefined)
      ? [{ path: [], issue: "scope and depth are available only in interactive mode" }]
      : []
  )
)

export const SnapshotRefSchema = Schema.String.check(
  Schema.isPattern(/^snap-[0-9a-f]{12}$/u)
).annotate({
  description:
    "The Snapshot ref printed under the interactive snapshot this action is built from: browser_snapshot, or the page the last action returned. Any other is refused."
})

export const PageAfterSchema = Schema.Union([
  Schema.Literal(PAGE_AFTER_NONE),
  Schema.Struct({
    scope: SnapshotParametersSchema.fields.scope,
    depth: SnapshotParametersSchema.fields.depth,
    max_chars: SnapshotParametersSchema.fields.max_chars
  })
]).annotate({
  description:
    "The interactive snapshot returned after the action; it authorizes the next action. Defaults to how this tab was last read; scope, depth, and max_chars work as in browser_snapshot. Set none only for a final action or right before browser_wait; never set none when you plan to inspect or act on the page next."
})

export const ScreenshotParametersSchema = Schema.Struct({
  tab_ref: TabRefSchema.annotate({
    description: "Exact tab ref from browser_tabs or browser_open."
  }),
  annotated: optBool(
    "Overlay visual element annotations. Defaults to false. Annotations are evidence only; call browser_snapshot before browser_act."
  )
})

const SEMANTIC_ACTIONS = new Set<string>(["click", "hover", "fill", "check"])

const stepFields = {
  action: Schema.Literals(Object.values(BROWSER_ACT_ACTION)).annotate({
    description:
      "One action to perform. press/scroll omit target; fill/type/press require value; select requires values."
  }),
  target: Schema.optionalKey(
    TargetSchema.pipe(
      Schema.annotateEncoded({
        description:
          "Element target required except for press and scroll. Use a fresh node_ref unless the action supports a semantic target."
      })
    )
  ),
  value: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(20_000)).annotate({
      description:
        "Text or key required for fill, type, and press (up to 20,000 characters). Never a password or a card number: use secret in browser_act, or vault_checkout for a card."
    })
  ),
  values: optDesc(
    Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(20_000))).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(100)
    ),
    "Values required only for select; provide 1-100 non-empty strings."
  ),
  direction: optDesc(
    Schema.Literals(["up", "down", "left", "right"]),
    "Scroll direction, valid only for action=scroll. Defaults to down."
  ),
  amount: optInt(
    1,
    10_000,
    "Scroll distance in pixels (1-10,000), only for action=scroll. Defaults to 500."
  )
}

const stepIssues = (input: {
  readonly action: (typeof BROWSER_ACT_ACTION)[keyof typeof BROWSER_ACT_ACTION]
  readonly target?: typeof TargetSchema.Type | undefined
  readonly username_target?: typeof TargetSchema.Type | undefined
  readonly value?: string | undefined
  readonly secret?: string | undefined
  readonly values?: ReadonlyArray<string> | undefined
  readonly direction?: "up" | "down" | "left" | "right" | undefined
  readonly amount?: number | undefined
}): Array<Schema.FilterIssue> => {
  const issues: Array<Schema.FilterIssue> = []
  const add = (cond: boolean, path: Array<string>, issue: string) => {
    if (cond) issues.push({ path, issue })
  }
  const noTarget =
    input.action === BROWSER_ACT_ACTION.press || input.action === BROWSER_ACT_ACTION.scroll
  add(noTarget && input.target !== undefined, ["target"], `is not used for ${input.action}`)
  add(!noTarget && input.target === undefined, ["target"], `is required for ${input.action}`)
  add(
    input.target?.node_ref === undefined &&
      input.target !== undefined &&
      !SEMANTIC_ACTIONS.has(input.action),
    ["target"],
    "this action requires a fresh node_ref"
  )
  if (input.secret !== undefined) {
    add(input.action !== BROWSER_ACT_ACTION.fill, ["secret"], "is available only for fill")
    add(input.value !== undefined, ["value"], "is not used with secret")
    add(
      input.target !== undefined && input.target.node_ref === undefined,
      ["target"],
      "a secret fills a fresh node_ref"
    )
    add(
      input.username_target !== undefined && input.username_target.node_ref === undefined,
      ["username_target"],
      "requires a fresh node_ref"
    )
  } else {
    add(input.username_target !== undefined, ["username_target"], "is available only with secret")
    add(
      ["fill", "type", "press"].includes(input.action) && input.value === undefined,
      ["value"],
      `is required for ${input.action}`
    )
  }
  add(
    input.username_target !== undefined && input.action !== BROWSER_ACT_ACTION.fill,
    ["username_target"],
    "is available only for fill"
  )
  add(
    input.action === BROWSER_ACT_ACTION.select && input.values === undefined,
    ["values"],
    "is required for select"
  )
  add(
    input.action !== BROWSER_ACT_ACTION.select && input.values !== undefined,
    ["values"],
    "is available only for select"
  )
  add(
    input.action !== BROWSER_ACT_ACTION.scroll &&
      (input.direction !== undefined || input.amount !== undefined),
    [],
    "direction and amount are available only for scroll"
  )
  return issues
}

export const StepSchema = Schema.Struct(stepFields).check(Schema.makeFilter(stepIssues))
export type StepInput = typeof StepSchema.Type

export const ActParametersSchema = Schema.Struct({
  tab_ref: TabRefSchema.annotate({
    description: "Tab of the latest interactive snapshot, which authorizes this one action."
  }),
  profile_ref: ProfileRefSchema.annotate({
    description: "Exact profile_ref for the snapshotted tab; it must still match at execution."
  }),
  origin: OriginSchema.annotate({
    description:
      "Exact current HTTP(S) origin, such as https://example.com, without a path. It must still match the tab at execution."
  }),
  ...stepFields,
  username_target: Schema.optionalKey(
    TargetSchema.pipe(
      Schema.annotateEncoded({
        description:
          "Optional email or username field target (fresh node_ref) for atomic sign-in when paired with secret on action=fill. Arden fills the Vault entry's saved username into username_target and its secret into target in one call."
      })
    )
  ),
  secret: Schema.optionalKey(
    SiteSecretNameSchema.annotate({
      description:
        "Name of a secret saved for this site with browser_ask_secret; fill only, in place of value, with a node_ref target. Pair with username_target when both email/username and password fields are on the page to fill both saved credentials atomically. Arden types it only while the tab is on the site it was saved for. You never see the value."
    })
  ),
  snapshot_ref: SnapshotRefSchema,
  snapshot: opt(PageAfterSchema)
}).check(Schema.makeFilter((input) => [...originIssues(input.origin), ...stepIssues(input)]))

export const StepsParametersSchema = Schema.Struct({
  tab_ref: TabRefSchema.annotate({
    description: "Tab of the latest interactive snapshot, which authorizes this batch of actions."
  }),
  profile_ref: ProfileRefSchema.annotate({
    description: "Exact profile_ref for the snapshotted tab; it must still match at execution."
  }),
  origin: OriginSchema.annotate({
    description:
      "Exact current HTTP(S) origin, such as https://example.com, without a path. It must still match the tab at execution."
  }),
  steps: Schema.Array(StepSchema).check(Schema.isMinLength(1), Schema.isMaxLength(20)).annotate({
    description:
      "1-20 actions in order, all built from this snapshot: fill fields, tick boxes, then click a button. Never takes secret; use browser_act for a saved password."
  }),
  snapshot_ref: SnapshotRefSchema,
  snapshot: opt(PageAfterSchema)
}).check(Schema.makeFilter((input) => originIssues(input.origin)))

export const WaitParametersSchema = Schema.Struct({
  tab_ref: TabRefSchema.annotate({
    description:
      "Exact tab ref. Waiting for any condition except download invalidates any prior action snapshot."
  }),
  condition: Schema.Literals(Object.values(BROWSER_WAIT_CONDITION)).annotate({
    description:
      "Condition kind: load state, URL pattern, visible text, element selector, elapsed time, or download: the next file this Session's browser downloaded finishes; returns its saved path in the Downloads folder."
  }),
  value: optStr(
    1,
    4_096,
    "Condition value: load state (load, domcontentloaded or networkidle), URL pattern, text, selector, or milliseconds for time. A time wait longer than timeout_ms fails. Length 1-4,096. Required for every condition except download, which takes none."
  ),
  timeout_ms: optInt(100, 60_000, "Maximum wait in milliseconds (100-60,000). Defaults to 30,000."),
  read: opt(ReadAfterSchema)
}).check(
  Schema.makeFilter((input) => {
    if (input.condition === BROWSER_WAIT_CONDITION.download)
      return input.value === undefined
        ? []
        : [{ path: ["value"], issue: "is not used with condition download" }]
    return input.value === undefined
      ? [{ path: ["value"], issue: "is required for this condition" }]
      : []
  })
)
