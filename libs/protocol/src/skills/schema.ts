import { Schema } from "effect"
import { splitMarketplaceSkillId, type MarketplaceSkillAddress } from "./marketplace-id.js"

export const SKILL_VERSION = { versioned: "versioned", unversioned: "unversioned" } as const
export const SKILL_PLACE = { builtin: "builtin", local: "local" } as const
export const SKILL_ORIGIN = { arden: "arden", shared: "shared" } as const

export const SKILL_NAME_PATTERN = "[a-z0-9_][a-z0-9_-]{0,63}"

export const SkillNameSchema = Schema.String.check(
  Schema.isPattern(new RegExp(`^${SKILL_NAME_PATTERN}$`))
)

export const SkillVersionSchema = Schema.String.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/)
)

export const MarketplaceSkillSourceSchema = Schema.String.check(
  Schema.isMinLength(3),
  Schema.isMaxLength(140),
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,38})\/[a-z0-9](?:[a-z0-9._-]{0,99})$/i)
)

const isMarketplaceSkillSource = Schema.is(MarketplaceSkillSourceSchema)
const isSkillName = Schema.is(SkillNameSchema)

const MarketplaceSkillIdSchema = Schema.String.check(
  Schema.isMinLength(5),
  Schema.isMaxLength(256),
  Schema.makeFilter((value) => {
    const address = splitMarketplaceSkillId(value)
    if (address === undefined) return "must contain a source and skill name"
    return isMarketplaceSkillSource(address.source) && isSkillName(address.name)
      ? undefined
      : "must be a GitHub owner/repository/skill ID"
  })
)

const isMarketplaceSkillId = Schema.is(MarketplaceSkillIdSchema)

export const readMarketplaceSkillId = (value: string): MarketplaceSkillAddress | undefined =>
  isMarketplaceSkillId(value) ? splitMarketplaceSkillId(value) : undefined

export const MarketplaceSkillSearchTextSchema = Schema.String.check(
  Schema.isMinLength(2),
  Schema.isMaxLength(256),
  Schema.makeFilter((value) => (value === value.trim() ? undefined : "must be trimmed"))
)

export const MarketplaceSkillSearchQuerySchema = Schema.Struct({
  q: MarketplaceSkillSearchTextSchema
})

export const SkillDescriptionSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4_096)
)

export const MarketplaceSkillInstallInputSchema = Schema.Struct({
  id: MarketplaceSkillIdSchema
})

export const SetSkillEnabledInputSchema = Schema.Struct({
  enabled: Schema.Boolean
})

const SkillVersionStateSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SKILL_VERSION.versioned), version: Schema.String }),
  Schema.Struct({ kind: Schema.Literal(SKILL_VERSION.unversioned) })
])

const SkillPlaceSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SKILL_PLACE.builtin), invocable: Schema.Boolean }),
  Schema.Struct({
    kind: Schema.Literal(SKILL_PLACE.local),
    origin: Schema.Literals(Object.values(SKILL_ORIGIN)),
    path: Schema.String
  })
])

const SkillSchema = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  version: SkillVersionStateSchema,
  enabled: Schema.Boolean,
  place: SkillPlaceSchema
})

const MarketplaceSkillSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  author: Schema.String,
  source: Schema.String,
  installs: Schema.Number,
  url: Schema.String,
  installed: Schema.Boolean
})

export const SkillListResponseSchema = Schema.Struct({ skills: Schema.Array(SkillSchema) })

export const MarketplaceSkillListResponseSchema = Schema.Struct({
  skills: Schema.Array(MarketplaceSkillSchema)
})

export const SkillInstallReceiptSchema = Schema.Struct({
  status: Schema.Literal("installed"),
  name: Schema.String,
  description: Schema.String,
  version: SkillVersionStateSchema
})

export const SkillContentSchema = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  version: SkillVersionStateSchema,
  content: Schema.String
})

export const SkillToggleReceiptSchema = Schema.Struct({
  name: Schema.String,
  enabled: Schema.Boolean
})

export const SkillRemoveReceiptSchema = Schema.Struct({
  status: Schema.Literal("removed"),
  name: Schema.String
})

export type SkillVersion = typeof SkillVersionStateSchema.Type
export type SkillOrigin = (typeof SKILL_ORIGIN)[keyof typeof SKILL_ORIGIN]
export type SkillPlace = typeof SkillPlaceSchema.Type
export type Skill = typeof SkillSchema.Type
export type MarketplaceSkill = typeof MarketplaceSkillSchema.Type
export type SkillInstallReceipt = typeof SkillInstallReceiptSchema.Type
export type SkillContent = typeof SkillContentSchema.Type
export type SkillToggleReceipt = typeof SkillToggleReceiptSchema.Type
export type SkillRemoveReceipt = typeof SkillRemoveReceiptSchema.Type

export const skillVersionText = (version: SkillVersion): string | null =>
  version.kind === SKILL_VERSION.versioned ? version.version : null
