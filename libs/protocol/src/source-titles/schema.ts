import { Schema } from "effect"

export const SOURCE_INPUT = { ref: "ref", place: "place" } as const
export const SOURCE_LINK = { linked: "linked", unlinked: "unlinked" } as const
export const SOURCE_DATE = { dated: "dated", undated: "undated" } as const
export const SOURCE_METADATA_STATUS = { resolved: "resolved", unavailable: "unavailable" } as const
export const SOURCE_UNAVAILABLE = {
  notConnected: "not_connected",
  notFound: "not_found",
  unsupported: "unsupported",
  unavailable: "unavailable",
  unnamed: "unnamed"
} as const
export const SOURCE_PROVIDER = {
  gmail: "gmail",
  web: "web",
  arden: "arden",
  google_drive: "google_drive",
  drive: "drive",
  unknown: "unknown"
} as const
export type SourceProvider = (typeof SOURCE_PROVIDER)[keyof typeof SOURCE_PROVIDER]
export const SOURCE_PLACE_KIND = {
  automation: "automation",
  run: "run",
  web_page: "web_page",
  reference: "reference"
} as const
export type SourcePlaceKind = (typeof SOURCE_PLACE_KIND)[keyof typeof SOURCE_PLACE_KIND]

const SourceLinkSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(SOURCE_LINK.linked),
    href: Schema.String.check(Schema.isMaxLength(4096))
  }),
  Schema.Struct({ kind: Schema.Literal(SOURCE_LINK.unlinked) })
])
const SourceRefSchema = Schema.NonEmptyString.check(Schema.isMaxLength(4096))
const SourceInput = Schema.Union([
  Schema.Struct({ type: Schema.Literal(SOURCE_INPUT.ref), ref: SourceRefSchema }),
  Schema.Struct({
    type: Schema.Literal(SOURCE_INPUT.place),
    ref: SourceRefSchema,
    provider: Schema.String.check(Schema.isMaxLength(64)),
    kind: Schema.String.check(Schema.isMaxLength(64)),
    title: Schema.String.check(Schema.isMaxLength(1024)),
    link: SourceLinkSchema
  })
])
export const SourceTitleRequestSchema = Schema.Struct({
  sources: Schema.Array(SourceInput).check(Schema.isMaxLength(50))
})
export type SourceLink = typeof SourceLinkSchema.Type
export type SourceMetadataInput = typeof SourceInput.Type
const SourceDateSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SOURCE_DATE.dated), at: Schema.String }),
  Schema.Struct({ kind: Schema.Literal(SOURCE_DATE.undated) })
])
const SourceMetadataSchema = Schema.Union([
  Schema.Struct({
    ref: Schema.String,
    provider: Schema.String,
    kind: Schema.String,
    status: Schema.Literal(SOURCE_METADATA_STATUS.resolved),
    title: Schema.String,
    date: SourceDateSchema,
    link: SourceLinkSchema
  }),
  Schema.Struct({
    ref: Schema.String,
    provider: Schema.String,
    kind: Schema.String,
    status: Schema.Literal(SOURCE_METADATA_STATUS.unavailable),
    reason: Schema.Literals(Object.values(SOURCE_UNAVAILABLE))
  })
])
export const SourceTitleResponseSchema = Schema.Struct({
  sources: Schema.Array(SourceMetadataSchema)
})
export type SourceDate = typeof SourceDateSchema.Type
export type SourceUnavailableReason = (typeof SOURCE_UNAVAILABLE)[keyof typeof SOURCE_UNAVAILABLE]
export type SourceMetadata = typeof SourceMetadataSchema.Type
