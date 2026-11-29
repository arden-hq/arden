import { ToolExecutionError, type StandardSchemaV1 } from "@arden-hq/loop"
import { Effect, Schema } from "effect"
import { recordApplied, type CallEffects } from "../execution/tool-effect.js"
import type {
  ApprovalFieldDraft,
  ApprovalPresentationDraft
} from "../persistence/tools/approval-draft.js"
import type { ServerApprovalPrompt, ServerToolMetadataInput } from "./define.js"
import { toolFailure, type ToolErrorShape } from "./tool-failure.js"

export type ApprovalFieldEntry =
  | ApprovalFieldDraft
  | readonly [label: string, value: string | undefined]
  | false
  | null
  | undefined

const approvalFields = (entries: ReadonlyArray<ApprovalFieldEntry>): Array<ApprovalFieldDraft> => {
  const fields: Array<ApprovalFieldDraft> = []
  for (const entry of entries) {
    if (!entry) continue
    if ("label" in entry) {
      fields.push(entry)
    } else {
      const [label, value] = entry
      if (value !== undefined) fields.push({ label, value })
    }
  }
  return fields
}

export const changeField = (label: string, from: string, to: string): ApprovalFieldDraft =>
  from === to ? { label, value: to } : { label, value: to, from }

export interface ApprovalCardInput {
  readonly title: string
  readonly subject?: string | undefined
  readonly fields?: ReadonlyArray<ApprovalFieldEntry>
  readonly body?: ApprovalPresentationDraft["body"] | undefined
  readonly approve_label?: string | undefined
  readonly reject_label?: string | undefined
  readonly note?: string | undefined
  readonly why?: string | undefined
  readonly grant_label?: string | undefined
  readonly grant_rule?: string | undefined
  readonly needs_grant?: ApprovalPresentationDraft["needs_grant"] | undefined
  readonly editable?: ApprovalPresentationDraft["editable"] | undefined
  readonly attachments?: ApprovalPresentationDraft["attachments"] | undefined
  readonly image?: ApprovalPresentationDraft["image"] | undefined
}

const CARD_KEYS = [
  "subject",
  "body",
  "approve_label",
  "reject_label",
  "note",
  "why",
  "grant_label",
  "grant_rule",
  "needs_grant",
  "editable",
  "attachments",
  "image"
] as const

export const approvalPresentation = (input: ApprovalCardInput): ApprovalPresentationDraft => {
  const draft: Record<string, unknown> = {
    title: input.title,
    fields: approvalFields(input.fields ?? [])
  }
  for (const key of CARD_KEYS) if (input[key] !== undefined) draft[key] = input[key]
  return draft as unknown as ApprovalPresentationDraft
}

export const approvalCard = (
  input: ApprovalCardInput & {
    readonly preview: string
    readonly diff?: string | undefined
    readonly data?: Readonly<Record<string, Schema.Json>> | undefined
    readonly userOnly?: boolean | undefined
  }
): ServerApprovalPrompt => ({
  preview: input.preview,
  presentation: approvalPresentation(input),
  ...(input.diff === undefined ? {} : { diff: input.diff }),
  ...(input.data === undefined ? {} : { data: input.data }),
  ...(input.userOnly === undefined ? {} : { userOnly: input.userOnly })
})

export const jsonArguments = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Json))

export const defaultBool = (
  description: string,
  fallback = false
): Schema.withDecodingDefault<Schema.Boolean, never> =>
  Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(fallback))).pipe(
    Schema.annotateEncoded({ description })
  )

export const defaultInt = (
  description: string,
  fallback: number,
  bounds?: { readonly min?: number; readonly max?: number }
): Schema.withDecodingDefault<Schema.Number, never> => {
  let schema = Schema.Number.check(Schema.isInt())
  if (bounds?.min !== undefined) schema = schema.check(Schema.isGreaterThanOrEqualTo(bounds.min))
  if (bounds?.max !== undefined) schema = schema.check(Schema.isLessThanOrEqualTo(bounds.max))
  return schema
    .pipe(Schema.withDecodingDefault(Effect.succeed(fallback)))
    .pipe(Schema.annotateEncoded({ description }))
}

export const strField = (description: string, min: number, max: number): Schema.String =>
  min === 0
    ? Schema.String.annotate({ description }).check(Schema.isMaxLength(max))
    : Schema.String.annotate({ description }).check(
        Schema.isMinLength(min),
        Schema.isMaxLength(max)
      )

export const optStr = (
  description: string,
  min: number,
  max: number
): Schema.optionalKey<Schema.String> => Schema.optionalKey(strField(description, min, max))

export const optBool = (description: string): Schema.optionalKey<Schema.Boolean> =>
  Schema.optionalKey(Schema.Boolean.annotate({ description }))

export const strList = (
  description: string,
  itemMin: number,
  itemMax: number,
  maxItems: number,
  minItems = 0
): Schema.$Array<Schema.String> => {
  const base = Schema.Array(
    Schema.String.check(Schema.isMinLength(itemMin), Schema.isMaxLength(itemMax))
  ).annotate({ description })
  return minItems > 0
    ? base.check(Schema.isMinLength(minItems), Schema.isMaxLength(maxItems))
    : base.check(Schema.isMaxLength(maxItems))
}

export const defaultStr = (
  description: string,
  fallback: string,
  min: number,
  max: number
): Schema.withDecodingDefault<Schema.String, never> =>
  (min === 0
    ? Schema.String.check(Schema.isMaxLength(max))
    : Schema.String.check(Schema.isMinLength(min), Schema.isMaxLength(max))
  )
    .pipe(Schema.withDecodingDefault(Effect.succeed(fallback)))
    .pipe(Schema.annotateEncoded({ description }))

export const enc = <S extends Schema.Top>(schema: S, description: string): S["Rebuild"] =>
  schema.pipe(Schema.annotateEncoded({ description }))

export const ann = <S extends Schema.Top>(schema: S, description: string): S["Rebuild"] =>
  schema.annotate({ description })

export const opt = <S extends Schema.Top>(schema: S): Schema.optionalKey<S> =>
  Schema.optionalKey(schema)

export const optDesc = <S extends Schema.Top>(
  schema: S,
  description: string
): Schema.optionalKey<S["Rebuild"]> => Schema.optionalKey(schema.annotate({ description }))

export const intField = (description: string, min: number, max?: number): Schema.Int =>
  Schema.Int.check(
    max === undefined
      ? Schema.isGreaterThanOrEqualTo(min)
      : Schema.isBetween({ minimum: min, maximum: max })
  ).annotate({ description })

export const optInt = (
  description: string,
  min: number,
  max?: number
): Schema.optionalKey<Schema.Int> => Schema.optionalKey(intField(description, min, max))

export const optNonEmpty = (
  description: string,
  max: number
): Schema.optionalKey<Schema.NonEmptyString> =>
  Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(max)).annotate({ description }))

export const nonEmptyField = (description: string, max?: number): Schema.NonEmptyString =>
  (max === undefined
    ? Schema.NonEmptyString
    : Schema.NonEmptyString.check(Schema.isMaxLength(max))
  ).annotate({ description })

export const trimField = (description: string, min = 1, max?: number): Schema.Trim["Rebuild"] =>
  (max === undefined
    ? Schema.Trim.check(Schema.isMinLength(min))
    : Schema.Trim.check(Schema.isMinLength(min), Schema.isMaxLength(max))
  ).pipe(Schema.annotateEncoded({ description }))

export const optTrim = (
  description: string,
  min = 1,
  max?: number
): Schema.optionalKey<Schema.Trim["Rebuild"]> => opt(trimField(description, min, max))

export const optArr = <S extends Schema.Top>(item: S): Schema.optionalKey<Schema.$Array<S>> =>
  opt(Schema.Array(item))

export const params = <
  Fields extends Schema.Struct.Fields &
    Readonly<Record<string, Schema.Top & { readonly DecodingServices: never }>>
>(
  fields: Fields
): StandardSchemaV1<Schema.Struct<Fields>["Encoded"], Schema.Struct<Fields>["Type"]> =>
  Schema.toStandardSchemaV1(
    Schema.Struct(fields) as unknown as Schema.Struct<Fields> & Schema.ConstraintDecoder<unknown>
  )

export const EMPTY_PARAMS: StandardSchemaV1<
  Record<string, never>,
  Record<string, never>
> = Schema.toStandardSchemaV1(Schema.Record(Schema.String, Schema.Never))

export const runEffect = <A, E>(effect: Effect.Effect<A, E>, signal?: AbortSignal): Promise<A> =>
  Effect.runPromise(effect, signal === undefined ? undefined : { signal })

export const runTool = <A, E extends ToolErrorShape>(
  effect: Effect.Effect<A, E>,
  signal: AbortSignal,
  onError: string | ((error: E) => ToolExecutionError)
): Promise<A> =>
  Effect.runPromise(
    effect.pipe(
      Effect.mapError((error) =>
        typeof onError === "string" ? toolFailure(error, onError) : onError(error)
      )
    ),
    { signal }
  )

export const applyTool = <A, E extends ToolErrorShape>(
  effects: CallEffects,
  effect: Effect.Effect<A, E>,
  signal: AbortSignal,
  onError: string | ((error: E) => ToolExecutionError)
): Promise<A> => recordApplied(effects, runTool(effect, signal, onError))

export const readToolMeta = <T extends Partial<ServerToolMetadataInput>>(
  meta: T & Pick<ServerToolMetadataInput, "display_name" | "source">
): ServerToolMetadataInput => ({
  effect: "none",
  kind: "tool",
  action: "read",
  changes_state: false,
  concurrency_group: null,
  destructive: null,
  ...meta
})

export const writeToolMeta = <T extends Partial<ServerToolMetadataInput>>(
  meta: T & Pick<ServerToolMetadataInput, "display_name" | "source" | "effect" | "destructive">
): ServerToolMetadataInput => ({
  kind: "tool",
  action: "write",
  changes_state: true,
  concurrency_group: null,
  target: "reported",
  ...meta
})

export interface TextPage {
  readonly content: string
  readonly notice: string
  readonly total: number
  readonly shown: number
  readonly hasMore: boolean
}

export function readTextPage(
  content: string,
  options: {
    readonly offset: number
    readonly limit: number
    readonly format?: "plain" | "numbered"
  }
): TextPage {
  const lines = content.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const start = Math.min(options.offset - 1, lines.length)
  const selected = lines.slice(start, start + options.limit)
  const end = start + selected.length
  const hasMore = end < lines.length
  const notice =
    selected.length === 0
      ? `[No lines at offset ${options.offset}; ${lines.length} lines total.]`
      : `[Showing lines ${start + 1}-${end} of ${lines.length}.${hasMore ? ` Use offset=${end + 1} to continue.` : " End of content."}]`
  return {
    content:
      options.format === "numbered"
        ? selected.map((line, index) => `${start + index + 1}|${line}`).join("")
        : selected.join(""),
    notice: options.offset === 1 && !hasMore ? "" : notice,
    total: lines.length,
    shown: selected.length,
    hasMore
  }
}
