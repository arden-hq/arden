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

export type SkillVersion =
  | { readonly kind: typeof SKILL_VERSION.versioned; readonly version: string }
  | { readonly kind: typeof SKILL_VERSION.unversioned }

export type SkillOrigin = (typeof SKILL_ORIGIN)[keyof typeof SKILL_ORIGIN]

export type SkillPlace =
  | { readonly kind: typeof SKILL_PLACE.builtin; readonly invocable: boolean }
  | {
      readonly kind: typeof SKILL_PLACE.local
      readonly origin: SkillOrigin
      readonly path: string
    }

export interface Skill {
  readonly name: string
  readonly description: string
  readonly version: SkillVersion
  readonly enabled: boolean
  readonly place: SkillPlace
}

export interface MarketplaceSkill {
  readonly id: string
  readonly name: string
  readonly author: string
  readonly source: string
  readonly installs: number
  readonly url: string
  readonly installed: boolean
}

export interface SkillInstallReceipt {
  readonly status: "installed"
  readonly name: string
  readonly description: string
  readonly version: SkillVersion
}

export interface SkillContent {
  readonly name: string
  readonly description: string
  readonly version: SkillVersion
  readonly content: string
}

export interface SkillToggleReceipt {
  readonly name: string
  readonly enabled: boolean
}

export interface SkillRemoveReceipt {
  readonly status: "removed"
  readonly name: string
}

export const skillVersionText = (version: SkillVersion): string | null =>
  version.kind === SKILL_VERSION.versioned ? version.version : null
