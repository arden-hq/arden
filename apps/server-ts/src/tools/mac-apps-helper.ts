import { ToolExecutionError } from "@arden-hq/loop"
import { countOf } from "@arden-hq/std/count"
import { ERRNO, isErrnoCode } from "@arden-hq/std/errors"
import { PLATFORM } from "@arden-hq/std/process"
import { isoDateTimeWords, parseCalendarDay } from "@arden-hq/std/time"
import { Option, Schema } from "effect"
import { execFile } from "node:child_process"

import type { CallEffects } from "../execution/tool-effect.js"
import type { JsonObject } from "../persistence/json.js"
import type { ApprovalPresentationDraft } from "../persistence/tools/approval-draft.js"
import {
  defineServerTool,
  type ServerApprovalPrompt,
  type ServerTool,
  type ServerToolMetadataInput
} from "./define.js"
import { toolRefusal } from "./tool-failure.js"
import {
  EMPTY_PARAMS,
  opt as optional,
  optBool,
  params,
  readToolMeta,
  writeToolMeta,
  type ApprovalFieldEntry
} from "./tool-kit.js"

const HELPER_TIMEOUT_MS = 150_000
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024
const MAC_APPS_SOURCE = "_mac_apps"
const MAC_APPS_WRITE_GROUP = "mac_apps_write"
const APPROVED_TARGET = "mac_target"

export interface MacAppsHelperOptions {
  readonly path?: string | undefined
  readonly platform?: NodeJS.Platform
  readonly timeoutMs?: number
}
export interface MacAppsHelper {
  readonly run: (
    args: ReadonlyArray<string>,
    options: { readonly signal: AbortSignal; readonly effects?: CallEffects }
  ) => Promise<unknown>
}
export interface LocalClock {
  readonly instant: (time: string) => number
  readonly localTime: (at: number) => string
}
export type TimeWords = (value: string) => string
export type OffsetMinutes = (at: Date) => number
export interface MacApps {
  readonly helper: MacAppsHelper
  readonly words: TimeWords
  readonly clock: LocalClock
}

type Outcome =
  | { readonly kind: "printed"; readonly stdout: string }
  | { readonly kind: "faulted"; readonly stderr: string }
  | { readonly kind: "missing" }
  | { readonly kind: "timed_out" }

const decodeFault = Schema.decodeUnknownOption(
  Schema.Struct({ error: Schema.String, message: Schema.String })
)
const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

const FAULT_PREVIEWS: Readonly<Record<string, string>> = {
  not_asked: "macOS did not ask for access",
  denied: "Access is off",
  restricted: "Access is blocked on this Mac",
  write_only: "Calendar access is add-only",
  not_found: "Not found",
  read_only: "Read-only",
  usage: "Invalid request",
  failed: "Not saved"
}
const COMMAND_TOOLS: Readonly<Record<string, string>> = {
  "calendar list": "mac_calendar_list_calendars",
  "calendar events": "mac_calendar_search",
  "reminders lists": "mac_reminders_list_lists",
  "reminders list": "mac_reminders_search",
  "contacts search": "mac_contacts_search"
}
const OPTION_PARAMETERS: Readonly<Record<string, string>> = {
  calendar: "calendar_id",
  list: "list_id",
  "all-day": "all_day",
  "due-before": "due_before",
  alert: "alert_minutes",
  span: "scope",
  undo: "reopen"
}
const REPEAT_WORDS: Readonly<Record<string, string>> = {
  daily: "Every day",
  weekly: "Every week",
  monthly: "Every month",
  yearly: "Every year"
}

const lookup = (map: Readonly<Record<string, string>>, key: string, fallback: string): string =>
  Object.hasOwn(map, key) ? (map[key] ?? fallback) : fallback

export const keepLines = (
  ...parts: ReadonlyArray<string | ReadonlyArray<string> | false | undefined>
): Array<string> => parts.flatMap((part) => (part === false || part === undefined ? [] : part))

export const taggedLine = (label: string, value: string | undefined): string | false =>
  value !== undefined && `${label}: ${value}`

const unavailable = (): ToolExecutionError =>
  toolRefusal(
    "The Calendar, Reminders and Contacts apps are reachable only through the Arden desktop app on a Mac, and they are not reachable here. Say so; do not try another way. For a connected Google account use the calendar_* tools.",
    "Mac apps are not available here"
  )

const unreadable = (change: boolean): ToolExecutionError =>
  toolRefusal(
    `The Mac's answer could not be read.${change ? " The change may or may not have been made: read the item before you try again." : ""}`,
    "Unreadable answer from the Mac"
  )

const toolWords = (message: string): string =>
  message
    .replace(/`arden-apple ([a-z]+ [a-z]+)`/gu, (whole, cmd: string) =>
      lookup(COMMAND_TOOLS, cmd, whole)
    )
    .replace(/--([a-z]+(?:-[a-z]+)*)/gu, (_, opt: string) => lookup(OPTION_PARAMETERS, opt, opt))

const execute = (
  path: string,
  args: ReadonlyArray<string>,
  signal: AbortSignal,
  timeoutMs: number
): Promise<Outcome> =>
  new Promise((resolve) => {
    execFile(
      path,
      [...args],
      { signal, timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES, encoding: "utf8" },
      (error, stdout, stderr) => {
        if (error === null) return resolve({ kind: "printed", stdout })
        if (isErrnoCode(error, ERRNO.ENOENT) || isErrnoCode(error, ERRNO.EACCES))
          return resolve({ kind: "missing" })
        if (error.killed === true && !signal.aborted) return resolve({ kind: "timed_out" })
        resolve({ kind: "faulted", stderr })
      }
    )
  })

export const makeMacAppsHelper = ({
  path = process.env["ARDEN_APPLE_APPS_HELPER"],
  platform = process.platform,
  timeoutMs = HELPER_TIMEOUT_MS
}: MacAppsHelperOptions = {}): MacAppsHelper => ({
  run: async (args, { signal, effects }) => {
    if (platform !== PLATFORM.darwin || path === undefined || path === "") throw unavailable()
    signal.throwIfAborted()
    effects?.sent()
    const outcome = await execute(path, args, signal, timeoutMs)
    if (outcome.kind === "printed") {
      const value = parseJson(outcome.stdout)
      if (Option.isNone(value)) throw unreadable(effects !== undefined)
      effects?.applied()
      return value.value
    }
    signal.throwIfAborted()
    if (outcome.kind === "missing") {
      effects?.failed()
      throw unavailable()
    }
    if (outcome.kind === "timed_out")
      throw toolRefusal(
        `The Mac did not answer in ${Math.round(timeoutMs / 1_000)} seconds; macOS may be waiting for the owner to allow access.${effects === undefined ? "" : " The change may or may not have been made: read the item before you try again."}`,
        "No answer from the Mac"
      )
    const fault = Option.flatMap(
      parseJson(outcome.stderr.trimEnd().split("\n").at(-1) ?? ""),
      decodeFault
    )
    if (Option.isNone(fault)) throw unreadable(effects !== undefined)
    effects?.failed()
    throw toolRefusal(
      toolWords(fault.value.message),
      lookup(FAULT_PREVIEWS, fault.value.error, "Mac app request failed")
    )
  }
})

export const helperArgs = (
  base: ReadonlyArray<string>,
  flags: Readonly<Record<string, string | number | boolean | ReadonlyArray<string> | undefined>>
): ReadonlyArray<string> => {
  const out = [...base]
  for (const [name, value] of Object.entries(flags)) {
    if (value === undefined || value === false) continue
    if (value === true) out.push(`--${name}`)
    else if (Array.isArray(value)) for (const item of value) out.push(`--${name}`, item)
    else out.push(`--${name}`, String(value))
  }
  return out
}

export const quotedLines = (text: string): ReadonlyArray<string> =>
  text.split(/\r?\n/u).map((line) => `> ${line}`)

export const optText = optional(Schema.String)
export const MAC_WHEN_DESC =
  "a day (2026-11-18), a time in this Mac's time zone (2026-11-18T09:30) or a time with an offset (2026-11-18T09:30:00+01:00)"
export const MAC_NOTES_MAX = 32_768
export const MAC_LINK_DESC = "A full link, such as https://example.com."

const req = (description: string, max: number) =>
  Schema.String.annotate({ description }).check(Schema.isMinLength(1), Schema.isMaxLength(max))
const opt = (description: string, max: number) => optional(req(description, max))
const clearable = (description: string, max: number) =>
  optional(Schema.String.annotate({ description }).check(Schema.isMaxLength(max)))
const when = (description: string) => req(`${description} Given as ${MAC_WHEN_DESC}.`, 64)
const optWhen = (description: string) => optional(when(description))
const ref = (description: string) =>
  Schema.String.annotate({ description }).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(1_024),
    Schema.isPattern(/^[^-]/u)
  )
const optRef = (description: string) => optional(ref(description))
const ids = (description: string) =>
  optional(
    Schema.Array(ref("One id."))
      .annotate({ description })
      .check(Schema.isMinLength(1), Schema.isMaxLength(50))
  )
const limit = (max: number, def: number) =>
  optional(
    Schema.Int.annotate({
      description: `Most results to return, from 1 to ${max}. Defaults to ${def}.`
    }).check(Schema.isBetween({ minimum: 1, maximum: max }))
  )
const repeat = (what: string) =>
  optional(
    Schema.Literals(["daily", "weekly", "monthly", "yearly"]).annotate({
      description: `Makes the ${what} repeat: daily, weekly, monthly or yearly.`
    })
  )

export const macField = {
  req,
  opt,
  clearable,
  when,
  optWhen,
  ref,
  optRef,
  ids,
  limit,
  repeat,
  bool: optBool
}

const macEffectTarget = (
  source: string,
  item: { readonly id: string; readonly title: string }
): { readonly source: string; readonly objectId: string; readonly title: string } => ({
  source,
  objectId: item.id,
  title: titleOf(item)
})

const CalendarRecordSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  writable: Schema.Boolean,
  default: Schema.Boolean,
  account: optText
})
export type MacCalendarRecord = typeof CalendarRecordSchema.Type
const CalendarListSchema = Schema.Array(CalendarRecordSchema)
const DeletedSchema = Schema.Struct({ deleted: Schema.String, title: Schema.String })

export const record = <S extends Schema.Top & Schema.ConstraintDecoder<unknown>>(
  schema: S,
  value: unknown
): S["Type"] => {
  const decoded = Schema.decodeUnknownOption(schema)(value)
  if (Option.isNone(decoded))
    throw toolRefusal(
      "The Mac's answer did not have the expected shape. Read the item again before you rely on it.",
      "Unexpected answer from the Mac"
    )
  return decoded.value
}

export const titleOf = (item: { readonly title: string }): string =>
  item.title === "" ? "(no title)" : item.title

const DAY = /^\d{4}-\d{2}-\d{2}$/u
const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/u
const OFFSET = /(?:Z|([+-])(\d{2}):(\d{2}))$/u
const DAY_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC"
})
const machineOffsetMinutes: OffsetMinutes = (at) => -at.getTimezoneOffset()
const withoutZone = (words: string): string => words.replace(/ \(UTC[^)]*\)$/u, "")

export const isDay = (value: string): boolean => DAY.test(value)

export const makeLocalClock = (
  offsetMinutes: OffsetMinutes = machineOffsetMinutes
): LocalClock => ({
  instant: (time) => {
    if (!LOCAL_TIME.test(time)) return Date.parse(time)
    const wall = Date.parse(`${time}Z`)
    return wall - offsetMinutes(new Date(wall)) * 60_000
  },
  localTime: (at) => new Date(at + offsetMinutes(new Date(at)) * 60_000).toISOString().slice(0, 16)
})

export const makeTimeWords =
  (offsetMinutes: OffsetMinutes = machineOffsetMinutes): TimeWords =>
  (value) => {
    if (isDay(value))
      return parseCalendarDay(value) === undefined
        ? value
        : DAY_FORMAT.format(new Date(`${value}T12:00:00Z`))
    if (LOCAL_TIME.test(value)) return withoutZone(isoDateTimeWords(`${value}Z`))
    const words = isoDateTimeWords(value)
    const offset = OFFSET.exec(value)
    if (words === value || offset === null) return words
    const sign = offset[1] === "-" ? -1 : 1
    const minutes =
      offset[1] === undefined ? 0 : sign * (Number(offset[2]) * 60 + Number(offset[3]))
    return minutes === offsetMinutes(new Date(value)) ? withoutZone(words) : words
  }

export const repeatWords = (rule: string): string => lookup(REPEAT_WORDS, rule, rule)

export const calendarWords = (calendar: MacCalendarRecord): string =>
  calendar.account === undefined || calendar.account === calendar.title
    ? calendar.title
    : `${calendar.title} (${calendar.account})`

export const macReadMeta = (
  permission: string,
  display_name: string,
  approval_preview: string
): ServerToolMetadataInput =>
  readToolMeta({
    background: true,
    source: MAC_APPS_SOURCE,
    policy_scope: "external",
    permissions: [permission],
    display_name,
    approval_preview
  })

export const macWriteMeta = (
  permission: string,
  display_name: string,
  approval_preview: string,
  destructive: boolean,
  idempotent: boolean
): ServerToolMetadataInput =>
  writeToolMeta({
    effect: "external",
    display: [{ fact: "card", value: "calendar" }],
    source: MAC_APPS_SOURCE,
    concurrency_group: MAC_APPS_WRITE_GROUP,
    default_approval: "ask",
    policy_scope: "external",
    permissions: [permission],
    display_name,
    approval_preview,
    destructive,
    idempotent
  })

type Place = "calendar" | "list"
const LISTING: Readonly<Record<Place, string>> = {
  calendar: "mac_calendar_list_calendars",
  list: "mac_reminders_list_lists"
}

const places = async ({ helper }: MacApps, kind: Place, signal: AbortSignal) =>
  record(
    CalendarListSchema,
    await helper.run(kind === "calendar" ? ["calendar", "list"] : ["reminders", "lists"], {
      signal
    })
  )

const pickTarget = (
  all: ReadonlyArray<MacCalendarRecord>,
  kind: Place,
  id: string | undefined
): MacCalendarRecord | undefined => {
  const found = all.find((item) => (id === undefined ? item.default : item.id === id))
  if (found === undefined && id !== undefined)
    throw toolRefusal(`No ${kind} has the id ${id}. Take one from ${LISTING[kind]}.`, "Not found")
  if (found !== undefined && !found.writable)
    throw toolRefusal(
      `The ${kind} "${found.title}" is read-only. Pick another one from ${LISTING[kind]}.`,
      "Read-only"
    )
  return found
}

export const writableTarget = async (
  apps: MacApps,
  kind: Place,
  id: string | undefined,
  signal: AbortSignal
): Promise<MacCalendarRecord | undefined> => pickTarget(await places(apps, kind, signal), kind, id)

export const changeablePlace = async (
  apps: MacApps,
  kind: Place,
  current: { readonly id?: string | undefined; readonly title: string },
  moveTo: string | undefined,
  signal: AbortSignal
): Promise<MacCalendarRecord | undefined> => {
  const all = await places(apps, kind, signal)
  const holding = all.filter((item) =>
    current.id === undefined ? item.title === current.title : item.id === current.id
  )
  if (holding.length > 0 && holding.every((item) => !item.writable))
    throw toolRefusal(
      `The ${kind} "${current.title}" is read-only, so nothing in it can be changed from here.`,
      "Read-only"
    )
  return moveTo === undefined ? undefined : pickTarget(all, kind, moveTo)
}

export const targetData = (
  target: MacCalendarRecord | undefined
): { readonly mac_target: string } | undefined =>
  target === undefined ? undefined : { [APPROVED_TARGET]: target.id }

const newItemTarget = async (
  apps: MacApps,
  kind: Place,
  input: {
    readonly id: string | undefined
    readonly approval: { readonly data?: Readonly<Record<string, unknown>> | undefined } | undefined
  },
  signal: AbortSignal
): Promise<string | undefined> => {
  if (input.id !== undefined) return input.id
  const approved = input.approval?.data?.[APPROVED_TARGET]
  return typeof approved === "string"
    ? approved
    : (await writableTarget(apps, kind, undefined, signal))?.id
}

export const nonEmpty = (value: string | undefined): string | undefined =>
  value === "" ? undefined : value

export const changedField = (
  label: string,
  next: string | undefined,
  before: string | undefined,
  cleared: string
): ApprovalFieldEntry => {
  if (next === undefined) return before === undefined ? false : { label, value: before }
  if (next === "" && before === undefined) return false
  return {
    label,
    value: next === "" ? cleared : next,
    ...(before === undefined ? {} : { from: before })
  }
}

export const notesBody = (
  before: string | undefined,
  next: string | undefined
): ApprovalPresentationDraft["body"] | undefined => {
  const text = next === "" ? "Remove notes" : (next ?? before)
  if (text === undefined || (next === "" && before === undefined)) return undefined
  return { label: "Notes", text, ...(next === undefined || before === undefined ? {} : { before }) }
}

export const requireChanges = (
  input: Readonly<Record<string, unknown>>,
  ignored: ReadonlySet<string>,
  what: string
): void => {
  if (!Object.entries(input).some(([key, value]) => !ignored.has(key) && value !== undefined))
    throw toolRefusal(`Provide at least one ${what} change.`, `No ${what} changes`)
}

export const searchResult = <T>(
  items: ReadonlyArray<T>,
  opts: {
    readonly empty: string
    readonly format: (item: T) => ReadonlyArray<string>
    readonly more: boolean
    readonly moreHint: string
    readonly note: string
    readonly unit: string
    readonly data: JsonObject
  }
): { readonly result: string; readonly preview: string; readonly data: JsonObject } => {
  const out = items.length === 0 ? [opts.empty] : items.map((item) => opts.format(item).join("\n"))
  if (opts.more) out.push(opts.moreHint)
  if (items.length > 0) out.push(opts.note)
  return { result: out.join("\n\n"), preview: countOf(items.length, opts.unit), data: opts.data }
}

export const makeListContainersTool = (
  helper: MacAppsHelper,
  spec: {
    readonly name: string
    readonly summary: string
    readonly group: string
    readonly description: string
    readonly displayName: string
    readonly approvalPreview: string
    readonly cmd: ReadonlyArray<string>
    readonly empty: string
    readonly defaultLabel: string
    readonly unit: string
    readonly dataKey: string
  }
): ServerTool =>
  defineServerTool({
    name: spec.name,
    summary: spec.summary,
    discovery: { group: spec.group },
    description: spec.description,
    parameters: EMPTY_PARAMS,
    metadata: macReadMeta(spec.group, spec.displayName, spec.approvalPreview),
    execute: async (_input, ctx) => {
      const items = record(CalendarListSchema, await helper.run(spec.cmd, { signal: ctx.signal }))
      return {
        result:
          items.length === 0
            ? spec.empty
            : items
                .map((item) =>
                  keepLines(
                    `[${item.id}] ${item.title}`,
                    taggedLine("Account", item.account),
                    !item.writable && "Read-only",
                    item.default && spec.defaultLabel
                  ).join("\n")
                )
                .join("\n\n"),
        preview: countOf(items.length, spec.unit),
        data: { [spec.dataKey]: items }
      }
    }
  })

export const createMacItem = async <
  S extends Schema.Top &
    Schema.ConstraintDecoder<unknown> & {
      readonly Type: { readonly id: string; readonly title: string }
    }
>(
  apps: MacApps,
  options: {
    readonly kind: "calendar" | "list"
    readonly source: string
    readonly containerId: string | undefined
    readonly approval: { readonly data?: JsonObject } | undefined
    readonly cmd: (container: string | undefined) => ReadonlyArray<string>
    readonly schema: S
    readonly signal: AbortSignal
    readonly effects: CallEffects
  }
): Promise<S["Type"]> => {
  const container = await newItemTarget(
    apps,
    options.kind,
    { id: options.containerId, approval: options.approval },
    options.signal
  )
  const created = record(
    options.schema,
    await apps.helper.run(options.cmd(container), {
      signal: options.signal,
      effects: options.effects
    })
  )
  await options.effects.created({
    source: options.source,
    objectId: created.id,
    title: titleOf(created)
  })
  return created
}

export const updateMacItem = async <S extends Schema.Top & Schema.ConstraintDecoder<unknown>>(
  helper: MacAppsHelper,
  options: {
    readonly source: string
    readonly current: { readonly id: string; readonly title: string }
    readonly cmd: ReadonlyArray<string>
    readonly schema: S
    readonly signal: AbortSignal
    readonly effects: CallEffects
  }
): Promise<S["Type"]> => {
  await options.effects.target(macEffectTarget(options.source, options.current))
  return record(
    options.schema,
    await helper.run(options.cmd, { signal: options.signal, effects: options.effects })
  )
}

export const deleteMacItem = async (
  helper: MacAppsHelper,
  options: Omit<Parameters<typeof updateMacItem>[1], "schema">
): Promise<string> => {
  const deleted = await updateMacItem(helper, { ...options, schema: DeletedSchema })
  return deleted.title === "" ? titleOf(options.current) : deleted.title
}

export const macDeleteTool = <
  RefField extends string,
  Item extends { readonly id: string; readonly title: string }
>(config: {
  readonly name: string
  readonly summary: string
  readonly group: string
  readonly description: string
  readonly refField: RefField
  readonly refSchema: Schema.Top & { readonly Type: string; readonly DecodingServices: never }
  readonly displayName: string
  readonly approvalPreview: string
  readonly prompt: (
    ref: string,
    signal: AbortSignal,
    render: (current: Item) => {
      readonly preview: string
      readonly title: string
      readonly approve_label: string
      readonly note?: string | undefined
    }
  ) => Promise<ServerApprovalPrompt>
  readonly promptTitle: string
  readonly promptNote?: (current: Item) => string | undefined
  readonly read: (ref: string, signal: AbortSignal) => Promise<Item>
  readonly helper: MacAppsHelper
  readonly cmd: (ref: string) => ReadonlyArray<string>
  readonly itemLabel: string
}): ServerTool =>
  defineServerTool({
    name: config.name,
    summary: config.summary,
    discovery: { group: config.group },
    description: config.description,
    parameters: params({ [config.refField]: config.refSchema }),
    metadata: macWriteMeta(config.group, config.displayName, config.approvalPreview, true, true),
    approvalPrompt: (input, ctx) =>
      config.prompt(
        (input as Readonly<Record<RefField, string>>)[config.refField],
        ctx.signal,
        (current) => ({
          preview: `Delete ${titleOf(current)}`,
          title: config.promptTitle,
          approve_label: "Delete",
          ...(config.promptNote?.(current) === undefined
            ? {}
            : { note: config.promptNote(current) })
        })
      ),
    execute: async (input, ctx, effects) => {
      const ref = (input as Readonly<Record<RefField, string>>)[config.refField]
      const current = await config.read(ref, ctx.signal)
      const title = await deleteMacItem(config.helper, {
        source: config.group,
        current,
        cmd: config.cmd(ref),
        signal: ctx.signal,
        effects
      })
      return {
        result: `Deleted the ${config.itemLabel} ${title}.`,
        preview: `Deleted ${title}`,
        data: { [config.refField]: ref, title }
      }
    }
  })
