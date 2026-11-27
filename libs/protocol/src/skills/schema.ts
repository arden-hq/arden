import { Schema } from "effect"
import { NonNegativeIntSchema } from "../common/schema.js"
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

const MarketplaceSkillAuthorSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(39),
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,38})$/i)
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

const SkillMarketplaceUrlSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(2_048),
  Schema.isPattern(/^https:\/\/skills\.sh\//)
)

export const SkillDescriptionSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4_096)
)

const SkillContentBodySchema = Schema.String.check(
  Schema.makeFilter((value) =>
    new TextEncoder().encode(value).byteLength <= 512 * 1024
      ? undefined
      : "must be at most 512 KiB as UTF-8"
  )
)

const SkillVersionStateSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SKILL_VERSION.versioned), version: SkillVersionSchema }),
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

export const SkillSchema = Schema.Struct({
  name: SkillNameSchema,
  description: SkillDescriptionSchema,
  version: SkillVersionStateSchema,
  enabled: Schema.Boolean,
  place: SkillPlaceSchema
})

export const SkillListResponseSchema = Schema.Struct({
  skills: Schema.Array(SkillSchema)
}).check(
  Schema.makeFilter((response) => {
    const names = new Set(response.skills.map((skill) => skill.name))
    return names.size === response.skills.length
      ? undefined
      : { path: ["skills"], issue: "contains duplicate skill names" }
  })
)

const MarketplaceSkillSchema = Schema.Struct({
  id: MarketplaceSkillIdSchema,
  name: SkillNameSchema,
  author: MarketplaceSkillAuthorSchema,
  source: MarketplaceSkillSourceSchema,
  installs: NonNegativeIntSchema,
  url: SkillMarketplaceUrlSchema,
  installed: Schema.Boolean
}).check(
  Schema.makeFilter((skill) => {
    if (skill.id !== `${skill.source}/${skill.name}`) {
      return { path: ["id"], issue: "must match source and name" }
    }
    if (skill.author !== skill.source.slice(0, skill.source.indexOf("/"))) {
      return { path: ["author"], issue: "must match the source owner" }
    }
    return skill.url === `https://skills.sh/${skill.id}`
      ? undefined
      : { path: ["url"], issue: "must match the marketplace ID" }
  })
)

export const MarketplaceSkillListResponseSchema = Schema.Struct({
  skills: Schema.Array(MarketplaceSkillSchema)
}).check(
  Schema.makeFilter((response) => {
    const ids = new Set(response.skills.map((skill) => skill.id))
    return ids.size === response.skills.length
      ? undefined
      : { path: ["skills"], issue: "contains duplicate marketplace IDs" }
  })
)

export const MarketplaceSkillInstallInputSchema = Schema.Struct({
  id: MarketplaceSkillIdSchema
})

export const SkillInstallReceiptSchema = Schema.Struct({
  status: Schema.Literal("installed"),
  name: SkillNameSchema,
  description: SkillDescriptionSchema,
  version: SkillVersionStateSchema
})

export const SkillContentSchema = Schema.Struct({
  name: SkillNameSchema,
  description: SkillDescriptionSchema,
  version: SkillVersionStateSchema,
  content: SkillContentBodySchema
})

export const SkillToggleReceiptSchema = Schema.Struct({
  name: SkillNameSchema,
  enabled: Schema.Boolean
})

export const SkillRemoveReceiptSchema = Schema.Struct({
  status: Schema.Literal("removed"),
  name: SkillNameSchema
})

export const SetSkillEnabledInputSchema = Schema.Struct({
  enabled: Schema.Boolean
})

export type SkillOrigin = (typeof SKILL_ORIGIN)[keyof typeof SKILL_ORIGIN]
export type SkillVersion = typeof SkillVersionStateSchema.Type
export type SkillPlace = typeof SkillPlaceSchema.Type
export type Skill = typeof SkillSchema.Type
export type SkillListResponse = typeof SkillListResponseSchema.Type
export type MarketplaceSkill = typeof MarketplaceSkillSchema.Type
export type MarketplaceSkillListResponse = typeof MarketplaceSkillListResponseSchema.Type
export type MarketplaceSkillInstallInput = typeof MarketplaceSkillInstallInputSchema.Type
export type SkillInstallReceipt = typeof SkillInstallReceiptSchema.Type
export type SkillContent = typeof SkillContentSchema.Type
export type SkillToggleReceipt = typeof SkillToggleReceiptSchema.Type
export type SkillRemoveReceipt = typeof SkillRemoveReceiptSchema.Type

export const skillVersionText = (version: SkillVersion): string | null =>
  version.kind === SKILL_VERSION.versioned ? version.version : null
