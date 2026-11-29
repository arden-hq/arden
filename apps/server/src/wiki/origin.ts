export const WIKI_ORIGIN_KIND = {
  user: "user",
  forget: "forget",
  rules: "rules",
  agent: "agent",
  automation: "automation",
  upkeep: "upkeep",
  capture: "capture",
  space_page: "space_page",
  system: "system"
} as const
type WikiOriginKind = (typeof WIKI_ORIGIN_KIND)[keyof typeof WIKI_ORIGIN_KIND]

const WIKI_USER_VIA = { filesystem: "filesystem", desktop: "desktop" } as const
type DesktopVia = `${typeof WIKI_USER_VIA.desktop}${string}`
type WikiUserVia = typeof WIKI_USER_VIA.filesystem | DesktopVia

const OWNER_TURN_ORIGINS = { forget: "memory.forget", rules: "memory.rules" } as const
type OwnerTurnKind = keyof typeof OWNER_TURN_ORIGINS

export type WikiCommitOrigin =
  | { readonly kind: typeof WIKI_ORIGIN_KIND.user; readonly via: WikiUserVia }
  | { readonly kind: OwnerTurnKind; readonly sessionId: string }
  | {
      readonly kind: typeof WIKI_ORIGIN_KIND.agent
      readonly sessionId: string | undefined
      readonly chainDepth?: number
    }
  | {
      readonly kind: typeof WIKI_ORIGIN_KIND.automation
      readonly automationId: string
      readonly chainDepth?: number
    }
  | {
      readonly kind: typeof WIKI_ORIGIN_KIND.upkeep
      readonly automationId: string
      readonly chainDepth?: number
    }
  | { readonly kind: typeof WIKI_ORIGIN_KIND.capture; readonly sessionId: string | undefined }
  | { readonly kind: typeof WIKI_ORIGIN_KIND.space_page }
  | { readonly kind: typeof WIKI_ORIGIN_KIND.system; readonly name: string }

export const WIKI_COMMIT_SOURCE = {
  user: "user",
  agent: "agent",
  automation: "automation",
  system: "system"
} as const
export type WikiCommitSource = (typeof WIKI_COMMIT_SOURCE)[keyof typeof WIKI_COMMIT_SOURCE]

export interface WikiCommitIdentity {
  readonly actor: string
  readonly origin: WikiCommitOrigin
  readonly reason: string
  readonly replayKey?: string
}

export const upkeepOrigin = (
  automationId: string,
  chainDepth?: number
): Extract<WikiCommitOrigin, { readonly kind: typeof WIKI_ORIGIN_KIND.upkeep }> => ({
  kind: "upkeep",
  automationId,
  ...(chainDepth === undefined ? {} : { chainDepth })
})

export const automationOrigin = (
  automationId: string,
  chainDepth?: number
): Extract<WikiCommitOrigin, { readonly kind: typeof WIKI_ORIGIN_KIND.automation }> => ({
  kind: "automation",
  automationId,
  ...(chainDepth === undefined ? {} : { chainDepth })
})

export const ownerInApp = (
  reason: string,
  via: DesktopVia = WIKI_USER_VIA.desktop
): WikiCommitIdentity => ({ actor: "user:desktop", origin: { kind: "user", via }, reason })

const AUTOMATION_PREFIX = "wiki.automation."
const UPKEEP_PREFIX = "wiki.upkeep."
const RETIRED_UPKEEP: ReadonlyMap<string, string> = new Map([
  ["wiki.maintenance", "builtin-wiki-maintenance"],
  ["wiki.automation.builtin-wiki-maintenance", "builtin-wiki-maintenance"]
])
const CHAINED = /^(.+)~(\d+)$/u

const chainMark = (depth: number | undefined): string =>
  depth === undefined || depth === 0 ? "" : `~${depth}`
const withChat = (base: string, sessionId: string | undefined): string =>
  sessionId === undefined ? base : `${base}@${sessionId}`
const chatOf = (origin: string, base: string): string | undefined | null => {
  if (origin === base) return undefined
  return origin.startsWith(`${base}@`) && origin.length > base.length + 1
    ? origin.slice(base.length + 1)
    : null
}

export const encodeWikiOrigin = (origin: WikiCommitOrigin): string => {
  switch (origin.kind) {
    case "user":
      return origin.via
    case "agent":
      return `${withChat("wiki.agent", origin.sessionId)}${chainMark(origin.chainDepth)}`
    case "automation":
      return `${AUTOMATION_PREFIX}${origin.automationId}${chainMark(origin.chainDepth)}`
    case "upkeep":
      return `${UPKEEP_PREFIX}${origin.automationId}${chainMark(origin.chainDepth)}`
    case "capture":
      return withChat("memory.capture", origin.sessionId)
    case "forget":
    case "rules":
      return withChat(OWNER_TURN_ORIGINS[origin.kind], origin.sessionId)
    case "space_page":
      return "space.page"
    case "system":
      return origin.name
  }
}

export const decodeWikiOrigin = (origin: string): WikiCommitOrigin => {
  if (origin === WIKI_USER_VIA.filesystem || origin.startsWith(WIKI_USER_VIA.desktop))
    return { kind: "user", via: origin as WikiUserVia }
  const agentChained = CHAINED.exec(origin)
  const agentChat = chatOf(agentChained?.[1] ?? origin, "wiki.agent")
  if (agentChat !== null)
    return {
      kind: "agent",
      sessionId: agentChat,
      ...(agentChained?.[2] === undefined ? {} : { chainDepth: Number(agentChained[2]) })
    }
  const captureChat = chatOf(origin, "memory.capture")
  if (captureChat !== null) return { kind: "capture", sessionId: captureChat }
  for (const kind of ["forget", "rules"] as const) {
    const ownerChat = chatOf(origin, OWNER_TURN_ORIGINS[kind])
    if (ownerChat !== null && ownerChat !== undefined) return { kind, sessionId: ownerChat }
  }
  if (origin === "space.page") return { kind: "space_page" }
  const prefix = [UPKEEP_PREFIX, AUTOMATION_PREFIX].find((each) => origin.startsWith(each))
  const named = prefix === undefined ? "" : origin.slice(prefix.length).trim()
  const chained = CHAINED.exec(named)
  const automationId = chained?.[1] ?? named
  const retired = RETIRED_UPKEEP.get(
    automationId === "" ? origin : `${prefix ?? ""}${automationId}`
  )
  if (automationId === "" && retired === undefined) return { kind: "system", name: origin }
  const depth = chained?.[2] === undefined ? undefined : Number(chained[2])
  return prefix === UPKEEP_PREFIX || retired !== undefined
    ? upkeepOrigin(retired ?? automationId, depth)
    : automationOrigin(automationId, depth)
}

const SOURCE_OF_ORIGIN: Readonly<Record<WikiOriginKind, WikiCommitSource>> = {
  user: "user",
  forget: "user",
  rules: "user",
  agent: "agent",
  automation: "automation",
  capture: "automation",
  upkeep: "automation",
  space_page: "system",
  system: "system"
}

export const wikiOriginSource = (origin: WikiCommitOrigin): WikiCommitSource =>
  SOURCE_OF_ORIGIN[origin.kind]
export const wikiOriginChat = (origin: WikiCommitOrigin): string | undefined =>
  "sessionId" in origin ? origin.sessionId : undefined
export const isAutomatedOrigin = (origin: WikiCommitOrigin): boolean =>
  wikiOriginSource(origin) === "automation"
export const isOwnerOrigin = (origin: WikiCommitOrigin): boolean =>
  wikiOriginSource(origin) === "user"
export const isCaptureWriter = (origin: WikiCommitOrigin): boolean => origin.kind === "capture"
export const isSpacePageWriter = (origin: WikiCommitOrigin): boolean => origin.kind === "space_page"
export const isOutsideEdit = (origin: WikiCommitOrigin): boolean =>
  origin.kind === "user" && origin.via === "filesystem"
export const isUpkeep = (origin: WikiCommitOrigin): boolean => origin.kind === "upkeep"
export const isProducer = (origin: WikiCommitOrigin, producer: string): boolean =>
  origin.kind === "automation" && origin.automationId === producer
