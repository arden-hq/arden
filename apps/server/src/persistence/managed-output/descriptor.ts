import { Schema } from "effect"
import {
  MANAGED_OBJECT_HASH,
  MANAGED_REF_KIND,
  readManagedObjectRef,
  type ManagedObjectAddress,
  type ManagedObjectFormat
} from "./ref.js"

export const MANAGED_OBJECT_KIND = "managed_output"

const ManagedObjectSourceSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("tool"),
    name: Schema.NonEmptyString,
    call_id: Schema.NonEmptyString
  }),
  Schema.Struct({
    kind: Schema.Literal("workflow"),
    workflow_ref: Schema.NonEmptyString,
    attempt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
  }),
  Schema.Struct({
    kind: Schema.Literal("user_message"),
    message_id: Schema.NonEmptyString
  })
])

export type ManagedObjectSource = (typeof ManagedObjectSourceSchema)["Type"]

const ManagedObjectDescriptorSchema = Schema.Struct({
  kind: Schema.Literal(MANAGED_OBJECT_KIND),
  ref: Schema.NonEmptyString,
  sha256: Schema.String.check(Schema.isPattern(MANAGED_OBJECT_HASH)),
  bytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  format: Schema.Literals(["text", "json"] as const),
  owner_session_hash: Schema.String.check(Schema.isPattern(MANAGED_OBJECT_HASH)),
  source: ManagedObjectSourceSchema
})

export interface ManagedObjectDescriptor {
  readonly kind: typeof MANAGED_OBJECT_KIND
  readonly ref: string
  readonly sha256: string
  readonly bytes: number
  readonly format: ManagedObjectFormat
  readonly owner_session_hash: string
  readonly source: ManagedObjectSource
}

export const managedObjectRefParts = (ref: string): ManagedObjectAddress | undefined => {
  const read = readManagedObjectRef(ref)
  return read.kind === MANAGED_REF_KIND.managed
    ? { owner: read.owner, digest: read.digest, format: read.format }
    : undefined
}

export const isManagedObjectSource = Schema.is(ManagedObjectSourceSchema)

const isDescriptor = Schema.is(ManagedObjectDescriptorSchema)

export const readManagedObjectDescriptor = (
  value: unknown
): ManagedObjectDescriptor | undefined => {
  if (!isDescriptor(value)) return undefined
  const parsed = managedObjectRefParts(value.ref)
  if (
    parsed === undefined ||
    parsed.owner !== value.owner_session_hash ||
    parsed.digest !== value.sha256 ||
    parsed.format !== value.format
  ) {
    return undefined
  }
  return value
}
