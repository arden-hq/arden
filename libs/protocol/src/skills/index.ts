import { routeFor, strictDecoderFor, strictEncoderFor } from "../common/boundary.js"
import {
  MarketplaceSkillInstallInputSchema,
  MarketplaceSkillListResponseSchema,
  MarketplaceSkillSearchTextSchema,
  SetSkillEnabledInputSchema,
  SKILL_NAME_PATTERN,
  SkillContentSchema,
  SkillInstallReceiptSchema,
  SkillListResponseSchema,
  SkillNameSchema,
  SkillRemoveReceiptSchema,
  SkillSchema,
  SkillToggleReceiptSchema
} from "./schema.js"

export * from "./schema.js"

export const skillDecoders = {
  list: strictDecoderFor(SkillListResponseSchema, "Invalid skill list"),
  skill: strictDecoderFor(SkillSchema, "Invalid skill"),
  marketplace: strictDecoderFor(
    MarketplaceSkillListResponseSchema,
    "Invalid skill marketplace response"
  ),
  content: strictDecoderFor(SkillContentSchema, "Invalid skill content"),
  installed: strictDecoderFor(SkillInstallReceiptSchema, "Invalid skill install response"),
  toggled: strictDecoderFor(SkillToggleReceiptSchema, "Invalid skill toggle response"),
  removed: strictDecoderFor(SkillRemoveReceiptSchema, "Invalid skill removal response")
} as const

const encodeInstall = strictEncoderFor(
  MarketplaceSkillInstallInputSchema,
  "Invalid marketplace skill install request"
)
const encodeEnabled = strictEncoderFor(SetSkillEnabledInputSchema, "Invalid skill toggle request")

export const skillRequests = {
  installMarketplace: (id: string): string => encodeInstall({ id }),
  setEnabled: (enabled: boolean): string => encodeEnabled({ enabled })
} as const

export const skillRoutes = {
  collection: "/skills",
  marketplacePopular: "/skills/marketplace/popular",
  marketplaceSearch: routeFor(
    MarketplaceSkillSearchTextSchema,
    (query) => `/skills/marketplace/search?${new URLSearchParams({ q: query }).toString()}`,
    "Invalid skill marketplace search"
  ),
  marketplaceInstall: "/skills/marketplace/install",
  item: routeFor(
    SkillNameSchema,
    (name) => `/skills/${encodeURIComponent(name)}`,
    "Invalid skill route"
  ),
  content: routeFor(
    SkillNameSchema,
    (name) => `/skills/${encodeURIComponent(name)}/content`,
    "Invalid skill-content route"
  )
} as const

const SKILL_MENTION = new RegExp(`(?:^|(?<=\\s))/(${SKILL_NAME_PATTERN})(?![\\w/-])`, "g")

export const skillMentions = (
  text: string
): ReadonlyArray<{
  readonly name: string
  readonly start: number
  readonly end: number
}> =>
  Array.from(text.matchAll(SKILL_MENTION)).flatMap((match) =>
    match[1] === undefined
      ? []
      : [{ name: match[1], start: match.index, end: match.index + match[0].length }]
  )
