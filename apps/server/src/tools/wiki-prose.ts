import {
  APP_DESTINATION_REF_KIND,
  collectBareArdenRefs,
  findLeakedSourceRefs,
  findNewLeakedArdenIds,
  linkBareArdenRefs,
  proseLinkViolationMessage,
  sourceRefViolationMessage,
  type AppDestinationRef
} from "@arden-hq/protocol/destinations"
import type { AutomationCatalog } from "../persistence/automations/catalog.js"
import type { SessionQueries } from "../persistence/sessions/queries.js"
import type { SpaceStore } from "../persistence/spaces/store.js"
import { TASK_ADDRESS, type WorkStore } from "../persistence/work/store.js"
import type { Snapshot } from "../wiki/snapshot.js"
import { toolRefusal } from "./tool-failure.js"
import { runEffect } from "./tool-kit.js"

export interface WikiProseLookups {
  readonly sessions?:
    | Pick<SessionQueries["Service"], "sessionIdForRef" | "loadHistoryHeader">
    | undefined
  readonly spaces?:
    | (Pick<SpaceStore["Service"], "getByRef" | "get"> &
        Partial<Pick<SpaceStore["Service"], "list">>)
    | undefined
  readonly work?: Pick<WorkStore["Service"], "get"> | undefined
  readonly automations?: Pick<AutomationCatalog["Service"], "list"> | undefined
}

export const sanitizeWikiProse = async ({
  body,
  previousBody,
  snapshot,
  sessions,
  spaces,
  work,
  automations,
  signal
}: WikiProseLookups & {
  readonly body: string
  readonly previousBody?: string | undefined
  readonly snapshot?: Snapshot | undefined
  readonly signal?: AbortSignal | undefined
}): Promise<string> => {
  const bare = collectBareArdenRefs(body)
  if (bare.length === 0) {
    const leaked = findNewLeakedArdenIds(previousBody, body)
    if (leaked.length > 0)
      throw toolRefusal(proseLinkViolationMessage(leaked), "Raw internal ID in prose")
    return body
  }

  const sessionTitles = new Map<string, string>()
  const spaceTitles = new Map<string, string>()
  const taskTitles = new Map<string, string>()
  let automationTitles: ReadonlyMap<string, string> | undefined

  for (const { destination } of bare) {
    if (destination.kind === APP_DESTINATION_REF_KIND.session && sessions !== undefined) {
      if (sessionTitles.has(destination.session_ref)) continue
      const sessionId = await runEffect(
        sessions.sessionIdForRef(destination.session_ref),
        signal
      ).catch(() => null)
      const header =
        sessionId === null
          ? null
          : await runEffect(sessions.loadHistoryHeader(sessionId), signal).catch(() => null)
      if (header?.name !== null && header?.name !== undefined && header.name.trim().length > 0)
        sessionTitles.set(destination.session_ref, header.name)
    } else if (destination.kind === APP_DESTINATION_REF_KIND.space && spaces !== undefined) {
      const key = "space_ref" in destination ? destination.space_ref : destination.space_id
      if (spaceTitles.has(key)) continue
      const space = await runEffect(
        "space_ref" in destination
          ? spaces.getByRef(destination.space_ref, true)
          : spaces.get(destination.space_id, true),
        signal
      ).catch(() => null)
      if (space?.name !== undefined && space.name.trim().length > 0)
        spaceTitles.set(key, space.name)
    } else if (
      (destination.kind === APP_DESTINATION_REF_KIND.task ||
        destination.kind === APP_DESTINATION_REF_KIND.taskFile) &&
      work !== undefined
    ) {
      const key = "task_ref" in destination ? destination.task_ref : destination.item_id
      if (taskTitles.has(key)) continue
      const task = await runEffect(
        work.get(
          "task_ref" in destination
            ? { kind: TASK_ADDRESS.ref, taskRef: destination.task_ref }
            : { kind: TASK_ADDRESS.item, itemId: destination.item_id }
        ),
        signal
      ).catch(() => null)
      if (task?.text !== undefined && task.text.trim().length > 0) taskTitles.set(key, task.text)
    } else if (
      destination.kind === APP_DESTINATION_REF_KIND.automation &&
      destination.automation_ref &&
      automations !== undefined &&
      automationTitles === undefined
    ) {
      const list = await runEffect(automations.list(), signal).catch(() => [])
      const map = new Map<string, string>()
      for (const item of list) {
        if (item.name.trim().length > 0) {
          map.set(item.automation_ref, item.name)
          map.set(item.task_id, item.name)
        }
      }
      automationTitles = map
    }
  }

  const pageTitles = new Map(
    (snapshot?.pages ?? []).map((record) => [record.resource.path.toLowerCase(), record.page.title])
  )

  const resolveTitle = (destination: AppDestinationRef): string | undefined => {
    switch (destination.kind) {
      case APP_DESTINATION_REF_KIND.session:
        return sessionTitles.get(destination.session_ref)
      case APP_DESTINATION_REF_KIND.space:
        return spaceTitles.get(
          "space_ref" in destination ? destination.space_ref : destination.space_id
        )
      case APP_DESTINATION_REF_KIND.task:
      case APP_DESTINATION_REF_KIND.taskFile:
        return taskTitles.get(
          "task_ref" in destination ? destination.task_ref : destination.item_id
        )
      case APP_DESTINATION_REF_KIND.automation:
        return destination.automation_ref
          ? automationTitles?.get(destination.automation_ref)
          : undefined
      case APP_DESTINATION_REF_KIND.memory:
        return destination.path ? pageTitles.get(destination.path.toLowerCase()) : undefined
      case APP_DESTINATION_REF_KIND.home:
      case APP_DESTINATION_REF_KIND.settings:
        return undefined
    }
  }

  const linked = linkBareArdenRefs(body, resolveTitle, { preferMemoryWikilinks: true })
  const leaked = findNewLeakedArdenIds(previousBody, linked)
  if (leaked.length > 0)
    throw toolRefusal(proseLinkViolationMessage(leaked), "Raw internal ID in prose")
  return linked
}

export const assertCleanWikiSources = (sources: ReadonlyArray<string>): void => {
  const leaked = findLeakedSourceRefs(sources)
  if (leaked.length > 0)
    throw toolRefusal(sourceRefViolationMessage(leaked), "Raw internal ID in sources")
}
