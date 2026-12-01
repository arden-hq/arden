import type { SessionQueries } from "../persistence/sessions/queries.js"
import {
  collectBareArdenRefs,
  findLeakedArdenIds,
  findLeakedSourceRefs,
  linkBareArdenRefs,
  proseLinkViolationMessage,
  sourceRefViolationMessage
} from "../wiki/prose-links.js"
import type { Snapshot } from "../wiki/snapshot.js"
import { toolRefusal } from "./tool-failure.js"
import { runEffect } from "./tool-kit.js"

type SessionTitleLookup = Pick<SessionQueries["Service"], "sessionIdForRef" | "loadHistoryHeader">

export const sanitizeWikiProse = async ({
  body,
  snapshot,
  sessions,
  signal
}: {
  readonly body: string
  readonly snapshot?: Snapshot | undefined
  readonly sessions?: SessionTitleLookup | undefined
  readonly signal?: AbortSignal | undefined
}): Promise<string> => {
  const leaked = findLeakedArdenIds(body)
  if (leaked.length > 0)
    throw toolRefusal(proseLinkViolationMessage(leaked), "Raw internal ID in prose")
  const bare = collectBareArdenRefs(body)
  if (bare.length === 0) return body
  const sessionTitles = new Map<string, string>()
  if (sessions !== undefined) {
    for (const ref of bare) {
      if (ref.kind !== "session") continue
      const publicRef = decodeURIComponent(ref.target)
      if (sessionTitles.has(publicRef)) continue
      const sessionId = await runEffect(sessions.sessionIdForRef(publicRef), signal).catch(
        () => null
      )
      const header =
        sessionId === null
          ? null
          : await runEffect(sessions.loadHistoryHeader(sessionId), signal).catch(() => null)
      if (header?.name !== null && header?.name !== undefined && header.name.trim().length > 0)
        sessionTitles.set(publicRef, header.name)
    }
  }
  const pageTitles = new Map(
    (snapshot?.pages ?? []).map((record) => [record.resource.path.toLowerCase(), record.page.title])
  )
  return linkBareArdenRefs(body, (ref) => {
    if (ref.kind === "session") return sessionTitles.get(decodeURIComponent(ref.target))
    if (ref.kind === "memory") return pageTitles.get(decodeURIComponent(ref.target).toLowerCase())
    return undefined
  })
}

export const assertCleanWikiSources = (sources: ReadonlyArray<string>): void => {
  const leaked = findLeakedSourceRefs(sources)
  if (leaked.length > 0)
    throw toolRefusal(sourceRefViolationMessage(leaked), "Raw internal ID in sources")
}
