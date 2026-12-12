import { INVALID_ARGUMENTS_OUTCOME, type ToolResult } from "@arden-hq/loop"
import {
  CHANGE_ENTRY_HREF_MAX,
  CHANGE_ENTRY_PLACE_MAX,
  CHANGE_ENTRY_TITLE_MAX,
  ChangeEntrySchema
} from "@arden-hq/protocol/effect/chat"
import { Option, Predicate, Schema } from "effect"
import { ReceiptOutcomeSchema } from "../../execution/tool-effect.js"

const S = Schema
const Id = S.NonEmptyString
const NullId = S.NullOr(Id)
const Opt = S.optionalKey
const Title = Opt(Id.check(S.isMaxLength(CHANGE_ENTRY_TITLE_MAX)))
const Href = Opt(Id.check(S.isMaxLength(CHANGE_ENTRY_HREF_MAX)))
const Domain = ChangeEntrySchema.fields.domain
const MAX_RES = 20

export const MUTATION_RESOURCE = {
  none: "none",
  versioned_resource: "versioned_resource",
  target: "target",
  resources: "resources",
  file_revision: "file_revision"
} as const

type ChangeDomain = (typeof ChangeEntrySchema.Type)["domain"]
const ReceiptResourceSchema = S.Union([
  S.Struct({
    kind: S.Literal("versioned_resource"),
    resource_ref: Id,
    before_version: Id,
    after_version: Id,
    domain: Opt(Domain),
    title: Title,
    href: Href
  }),
  S.Struct({
    kind: S.Literal("target"),
    resource_ref: Id,
    domain: Domain,
    title: Title,
    href: Href
  })
])
type ReceiptResource = typeof ReceiptResourceSchema.Type

const MutationReceiptV1Schema = S.Struct({
  version: S.Literal(1),
  operation_id: Id,
  receipt_ref: Id,
  outcome: ReceiptOutcomeSchema,
  resource_ref: NullId,
  before_version: NullId,
  after_version: NullId,
  reconcile: S.NullOr(
    S.Struct({
      kind: S.Literal(MUTATION_RESOURCE.file_revision),
      absolute_path: Id,
      before_version: Id,
      after_version: Id
    })
  ),
  resource_kind: Opt(S.Literal(MUTATION_RESOURCE.target)),
  domain: Opt(Domain),
  title: Title,
  href: Href,
  resources: Opt(S.Array(ReceiptResourceSchema).check(S.isMinLength(1), S.isMaxLength(MAX_RES))),
  resources_omitted: Opt(S.Int.check(S.isGreaterThan(0)))
}).check(
  S.makeFilter((r) => {
    const rec = r.reconcile
    if (r.resources !== undefined) {
      return [r.resource_ref, r.before_version, r.after_version, rec].every((x) => x === null) &&
        [r.resource_kind, r.domain, r.title, r.href].every((x) => x === undefined)
        ? undefined
        : "a receipt that lists its resources keeps no single resource"
    }
    if (r.resources_omitted !== undefined)
      return "only a receipt that lists its resources counts the ones it left out"
    if (r.resource_kind === MUTATION_RESOURCE.target) {
      return r.resource_ref !== null &&
        r.before_version === null &&
        r.after_version === null &&
        rec === null &&
        r.domain !== undefined
        ? undefined
        : "a target receipt names its resource and domain and keeps no versions"
    }
    if (rec === null) {
      const v = [r.resource_ref, r.before_version, r.after_version]
      return v.every((x) => x === null) || v.every((x) => x !== null)
        ? undefined
        : "resource and version fields must be all present or all absent"
    }
    return r.resource_ref === `file:${rec.absolute_path}` &&
      r.before_version === rec.before_version &&
      r.after_version === rec.after_version
      ? undefined
      : "file reconciliation must match the receipt resource and versions"
  })
)

export type MutationReceiptV1 = (typeof MutationReceiptV1Schema)["Type"]
export interface MutationOperationIdentity {
  readonly runId: string
  readonly toolCallId: string
}

type Label = { readonly domain?: ChangeDomain; readonly title?: string; readonly href?: string }
type ArdenResource =
  | ({
      readonly kind: typeof MUTATION_RESOURCE.versioned_resource
      readonly resourceRef: string
      readonly beforeVersion: string
      readonly afterVersion: string
    } & Label)
  | ({
      readonly kind: typeof MUTATION_RESOURCE.target
      readonly resourceRef: string
      readonly domain: ChangeDomain
    } & Omit<Label, "domain">)

export interface MakeMutationReceiptInput {
  readonly identity: MutationOperationIdentity
  readonly outcome: MutationReceiptV1["outcome"]
  readonly resource:
    | { readonly kind: typeof MUTATION_RESOURCE.none }
    | ArdenResource
    | {
        readonly kind: typeof MUTATION_RESOURCE.resources
        readonly resources: ReadonlyArray<ArdenResource>
      }
    | {
        readonly kind: typeof MUTATION_RESOURCE.file_revision
        readonly absolutePath: string
        readonly beforeVersion: string
        readonly afterVersion: string
      }
}

export type ListedResource =
  | ReceiptResource
  | ({
      readonly kind: typeof MUTATION_RESOURCE.file_revision
      readonly resource_ref: string
      readonly before_version: string
      readonly after_version: string
    } & Label)

const decodeReceipt = S.decodeUnknownOption(MutationReceiptV1Schema, { onExcessProperty: "error" })

export const boundedLabel = (label: {
  readonly title?: string | undefined
  readonly href?: string | undefined
}): { readonly title?: string; readonly href?: string } => {
  const title = label.title?.trim().slice(0, CHANGE_ENTRY_TITLE_MAX)
  const href = label.href
  const ok =
    href !== undefined &&
    href.length <= CHANGE_ENTRY_HREF_MAX &&
    /^(?:https?:\/\/|arden:)\S+$/i.test(href)
  return { ...(title ? { title } : {}), ...(ok ? { href } : {}) }
}
export const boundedPlace = (place: string | undefined): string | undefined =>
  place?.trim().slice(0, CHANGE_ENTRY_PLACE_MAX) || undefined
export const mutationOperationId = (id: MutationOperationIdentity): string =>
  `tool-call:${id.runId}:${id.toolCallId}`

const receiptResource = (r: ArdenResource): ReceiptResource =>
  r.kind === MUTATION_RESOURCE.target
    ? { kind: "target", resource_ref: r.resourceRef, domain: r.domain, ...boundedLabel(r) }
    : {
        kind: "versioned_resource",
        resource_ref: r.resourceRef,
        before_version: r.beforeVersion,
        after_version: r.afterVersion,
        ...(r.domain === undefined ? {} : { domain: r.domain }),
        ...boundedLabel(r)
      }

export const makeMutationReceipt = (input: MakeMutationReceiptInput): MutationReceiptV1 => {
  const op = mutationOperationId(input.identity)
  const base = {
    version: 1 as const,
    operation_id: op,
    receipt_ref: op,
    outcome: input.outcome,
    resource_ref: null,
    before_version: null,
    after_version: null,
    reconcile: null
  }
  const r = input.resource
  switch (r.kind) {
    case MUTATION_RESOURCE.none:
      return base
    case MUTATION_RESOURCE.resources: {
      const distinct = [...new Map(r.resources.map((x) => [x.resourceRef, x])).values()]
      if (distinct.length === 0) return base
      const omitted = distinct.length - MAX_RES
      return {
        ...base,
        resources: distinct.slice(0, MAX_RES).map(receiptResource),
        ...(omitted > 0 ? { resources_omitted: omitted } : {})
      }
    }
    case MUTATION_RESOURCE.versioned_resource:
      return {
        ...base,
        resource_ref: r.resourceRef,
        before_version: r.beforeVersion,
        after_version: r.afterVersion,
        ...(r.domain === undefined ? {} : { domain: r.domain }),
        ...boundedLabel(r)
      }
    case MUTATION_RESOURCE.target:
      return {
        ...base,
        resource_ref: r.resourceRef,
        resource_kind: "target",
        domain: r.domain,
        ...boundedLabel(r)
      }
    case MUTATION_RESOURCE.file_revision:
      return {
        ...base,
        resource_ref: `file:${r.absolutePath}`,
        before_version: r.beforeVersion,
        after_version: r.afterVersion,
        reconcile: {
          kind: "file_revision",
          absolute_path: r.absolutePath,
          before_version: r.beforeVersion,
          after_version: r.afterVersion
        }
      }
  }
}

export const receiptResources = (r: MutationReceiptV1): ReadonlyArray<ListedResource> => {
  if (r.resources !== undefined) return r.resources
  if (r.resource_ref === null) return []
  const label = {
    ...(r.domain === undefined ? {} : { domain: r.domain }),
    ...(r.title === undefined ? {} : { title: r.title }),
    ...(r.href === undefined ? {} : { href: r.href })
  }
  if (r.resource_kind === MUTATION_RESOURCE.target)
    return r.domain === undefined
      ? []
      : [{ kind: "target", resource_ref: r.resource_ref, ...label, domain: r.domain }]
  if (r.before_version === null || r.after_version === null) return []
  const v = {
    resource_ref: r.resource_ref,
    before_version: r.before_version,
    after_version: r.after_version,
    ...label
  }
  return [
    r.reconcile?.kind === MUTATION_RESOURCE.file_revision
      ? { kind: "file_revision", ...v }
      : { kind: "versioned_resource", ...v }
  ]
}

export const mutationReceiptHost = (
  input: MakeMutationReceiptInput
): Readonly<Record<string, unknown>> => ({
  mutation_receipt: makeMutationReceipt(input)
})
export const readMutationReceipt = (host: unknown): MutationReceiptV1 | undefined =>
  Predicate.isObject(host) ? Option.getOrUndefined(decodeReceipt(host.mutation_receipt)) : undefined

export const readOperationReceipt = (
  host: unknown,
  operationId: string
): MutationReceiptV1 | undefined => {
  const receipt = readMutationReceipt(host)
  return receipt?.operation_id === operationId && receipt.receipt_ref === operationId
    ? receipt
    : undefined
}

export const attachMutationReceipt = (
  result: ToolResult,
  input: MakeMutationReceiptInput
): ToolResult => ({
  ...result,
  host: { ...(result.host ?? {}), ...mutationReceiptHost(input) }
})

type NotRunReason = "approval" | "task_direction"
export const NOT_RUN_HOST: { readonly not_run: NotRunReason } = { not_run: "approval" }
export const DIRECTION_REVIEW_HOST: { readonly not_run: NotRunReason } = {
  not_run: "task_direction"
}

export const ensureMutationReceipt = (
  identity: MutationOperationIdentity,
  result: ToolResult
): ToolResult => {
  if (readOperationReceipt(result.host, mutationOperationId(identity)) !== undefined) return result
  const notRun =
    result.host?.["not_run"] === NOT_RUN_HOST.not_run ||
    result.host?.["not_run"] === DIRECTION_REVIEW_HOST.not_run
  return attachMutationReceipt(result, {
    identity,
    outcome: result.data?.["outcome"] === INVALID_ARGUMENTS_OUTCOME || notRun ? "no_op" : "unknown",
    resource: { kind: "none" }
  })
}
