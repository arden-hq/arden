import { routeFor, strictEncoderFor } from "../common/boundary.js"
import {
  MarketplaceSkillInstallInputSchema,
  MarketplaceSkillSearchTextSchema,
  SetSkillEnabledInputSchema,
  SKILL_NAME_PATTERN,
  SkillNameSchema
} from "./schema.js"

export * from "./schema.js"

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
