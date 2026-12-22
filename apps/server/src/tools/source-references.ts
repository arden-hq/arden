import {
  APP_DESTINATION_REF_KIND,
  appDestinationHref,
  normalizeLegacySourceRef,
  parseAppDestinationHref
} from "@arden-hq/protocol/destinations"
import { accountReadyFor } from "@arden-hq/protocol/google"
import {
  SOURCE_DATE,
  SOURCE_INPUT,
  SOURCE_LINK,
  SOURCE_METADATA_STATUS,
  SOURCE_PLACE_KIND,
  SOURCE_PROVIDER,
  type SourceLink,
  type SourceMetadata,
  type SourceMetadataInput
} from "@arden-hq/protocol/source-titles"
import { clipLine } from "@arden-hq/std/text"
import { PUBLIC_WEB_URL, publicWebUrl, webSourceTitle } from "@arden-hq/std/url"
import { DateTime, Effect, Schema } from "effect"

import { memoryHref } from "../lib/memory-link.js"
import type { AutomationCatalog } from "../persistence/automations/catalog.js"
import { AutomationId } from "../persistence/automations/model.js"
import { connectionItemRefToken } from "../persistence/connections/item-ref.js"
import {
  CONNECTION_ITEM_AVAILABILITY,
  type ConnectionItemStore
} from "../persistence/connections/store.js"
import type { RunQueries } from "../persistence/runs/queries.js"
import type { SessionQueries } from "../persistence/sessions/queries.js"
import type { SpaceStore } from "../persistence/spaces/store.js"
import { TASK_ADDRESS, type WorkStore } from "../persistence/work/store.js"
import { currentMillis } from "../runtime/clock.js"
import type { Wiki } from "../wiki/service.js"
import { automationResource } from "./automation-records.js"
import { chatTarget } from "./call-receipt.js"
import type { GoogleToolConnections } from "./google-accounts.js"
import { parseFileRef } from "./google-drive-support.js"
import { GMAIL_API, header, message, messageDate, thread } from "./google-gmail-mime.js"
import { GMAIL_REF_KIND, emailSource, gmailRefKind, parseGmailRef } from "./google-gmail-refs.js"
import { decodeGoogle, googleCall } from "./google-request.js"
import { readHtml, WEB_FORMAT } from "../content/content.js"
import { opt, runEffect } from "./tool-kit.js"
import { fetchPage } from "./web-fetch.js"

const unlinked: SourceLink = { kind: SOURCE_LINK.unlinked }
const undated = { kind: SOURCE_DATE.undated } as const
const linkTo = (href: string | null | undefined): SourceLink =>
  href === null || href === undefined ? unlinked : { kind: SOURCE_LINK.linked, href }

const HTML_MIMES = new Set(["text/html", "application/xhtml+xml"])

const makeSourceTitles = () => {
  const cache = new Map<string, { title: string | null; expires: number }>()
  const pending = new Map<string, Promise<string | null>>()
  const active = new Set<Promise<string | null>>()
  return async (input: {
    readonly url: string
    readonly title: string
  }): Promise<string | null> => {
    const page = publicWebUrl(input.url)
    if (page.kind !== PUBLIC_WEB_URL.ok) return null
    const own = webSourceTitle(input.title, input.url)
    if (own !== undefined) return own
    const key = page.url.href
    const hit = cache.get(key)
    if (hit !== undefined && hit.expires > currentMillis()) return hit.title
    const joined = pending.get(key)
    if (joined !== undefined) return joined
    if (pending.size >= 32) return null
    const run = (async () => {
      while (active.size >= 4) await Promise.race(active)
      const signal = AbortSignal.timeout(5000)
      const fetch = fetchPage(page.url, "html", signal)
        .then(async (result) => {
          const mime = result.contentType.split(";", 1)[0]?.trim().toLowerCase() ?? ""
          if (!HTML_MIMES.has(mime)) return null
          const { title } = await readHtml(
            { html: result.content, format: WEB_FORMAT.html },
            signal
          )
          const named = title === undefined ? undefined : webSourceTitle(title, input.url)
          return named === undefined ? null : clipLine(named, 256)
        })
        .catch(() => null)
      active.add(fetch)
      const title = await fetch
      active.delete(fetch)
      cache.delete(key)
      cache.set(key, { title, expires: currentMillis() + (title === null ? 300_000 : 86_400_000) })
      if (cache.size > 512) {
        const oldest = cache.keys().next().value
        if (oldest !== undefined) cache.delete(oldest)
      }
      pending.delete(key)
      return title
    })()
    pending.set(key, run)
    return run
  }
}

const DriveMetadata = decodeGoogle(
  Schema.Struct({
    id: Schema.NonEmptyString,
    name: Schema.NonEmptyString,
    webViewLink: opt(Schema.String)
  }),
  { service: "google_drive", label: "file" }
)

export function makeSourceReferences({
  google,
  automations,
  runs,
  sessions,
  spaces,
  work,
  wiki,
  connectionItems
}: {
  readonly automations?: Pick<AutomationCatalog["Service"], "get" | "list">
  readonly runs?: Pick<RunQueries["Service"], "get">
  readonly sessions?: Pick<SessionQueries["Service"], "loadHistoryHeader" | "sessionIdForRef">
  readonly spaces?: Pick<SpaceStore["Service"], "getByRef" | "get">
  readonly work?: Pick<WorkStore["Service"], "get">
  readonly wiki?: Pick<Wiki["Service"], "snapshot">
  readonly connectionItems?: Pick<ConnectionItemStore["Service"], "availability">
  readonly google: GoogleToolConnections
}): {
  readonly read: (
    sources: ReadonlyArray<SourceMetadataInput>
  ) => Promise<ReadonlyArray<SourceMetadata>>
} {
  const readTitle = makeSourceTitles()
  const cache = new Map<string, { at: number; value: SourceMetadata }>()
  const pending = new Map<string, Promise<SourceMetadata>>()
  const active = new Set<Promise<SourceMetadata>>()
  const readOne = async (input: SourceMetadataInput): Promise<SourceMetadata> => {
    const place = input.type === SOURCE_INPUT.place ? input : undefined
    const href = place?.link.kind === SOURCE_LINK.linked ? place.link.href : undefined
    const normalizedArdenRef =
      place === undefined ? (normalizeLegacySourceRef(input.ref) ?? input.ref) : input.ref
    const ardenDestination = parseAppDestinationHref(href ?? normalizedArdenRef)
    const web = publicWebUrl(href ?? input.ref)
    const gmailKind = gmailRefKind(input.ref)
    const mailKind = gmailKind ?? GMAIL_REF_KIND.message
    let provider = place?.provider
    if (provider === undefined) {
      if (ardenDestination !== null) {
        provider =
          ardenDestination.kind === APP_DESTINATION_REF_KIND.memory
            ? "memory"
            : SOURCE_PROVIDER.arden
      } else if (gmailKind !== undefined) provider = SOURCE_PROVIDER.gmail
      else if (web.kind === PUBLIC_WEB_URL.ok) provider = SOURCE_PROVIDER.web
      else provider = SOURCE_PROVIDER.unknown
    }
    let kind = place?.kind
    if (kind === undefined) {
      if (ardenDestination !== null) {
        kind =
          ardenDestination.kind === APP_DESTINATION_REF_KIND.memory ? "page" : ardenDestination.kind
      } else if (provider === SOURCE_PROVIDER.gmail) kind = mailKind
      else
        kind =
          web.kind === PUBLIC_WEB_URL.ok ? SOURCE_PLACE_KIND.web_page : SOURCE_PLACE_KIND.reference
    }
    const identity = { ref: input.ref, provider, kind }
    const unavailable = (
      reason: "not_connected" | "not_found" | "unsupported" | "unavailable" | "unnamed"
    ): SourceMetadata => ({ ...identity, status: "unavailable", reason })
    if (place?.title.trim() && provider !== SOURCE_PROVIDER.web)
      return {
        ...identity,
        status: "resolved",
        title: place.title,
        date: undated,
        link: place.link
      }
    const drive =
      provider === SOURCE_PROVIDER.google_drive ||
      provider === SOURCE_PROVIDER.drive ||
      (web.kind === PUBLIC_WEB_URL.ok &&
        ["docs.google.com", "drive.google.com"].includes(web.url.hostname))
    let accountKey = ""
    if (provider === SOURCE_PROVIDER.gmail) {
      try {
        const ref = parseGmailRef(mailKind, input.ref)
        const account = google
          .accounts()
          .find(
            (candidate) =>
              candidate.email.toLowerCase() === ref.account.toLowerCase() ||
              candidate.id === ref.account
          )
        if (!account || !accountReadyFor(account, "gmail")) return unavailable("not_connected")
        accountKey = account.id
      } catch {
        return unavailable("unsupported")
      }
    }
    if (drive) {
      try {
        const ref = parseFileRef(input.ref)
        const accounts = google
          .accounts()
          .filter((account) => accountReadyFor(account, "google_drive"))
        const account = accounts.find((entry) =>
          ref.accountRef === undefined
            ? accounts.length === 1
            : entry.id === ref.accountRef ||
              entry.email.toLowerCase() === ref.accountRef.toLowerCase()
        )
        if (account) accountKey = account.id
        else if (web.kind !== PUBLIC_WEB_URL.ok) return unavailable("not_connected")
      } catch {
        return unavailable("unsupported")
      }
    }
    const key = JSON.stringify([accountKey, input])
    const cacheable = provider === SOURCE_PROVIDER.gmail || (drive && accountKey !== "")
    const held = cacheable ? cache.get(key) : undefined
    const holdMillis = held?.value.status === SOURCE_METADATA_STATUS.resolved ? 86400000 : 300000
    if (held && currentMillis() - held.at < holdMillis) return held.value
    const joined = pending.get(key)
    if (joined) return joined
    if (pending.size >= 64) return unavailable("unavailable")
    const perform = async (): Promise<SourceMetadata> => {
      try {
        if (ardenDestination !== null) {
          if (ardenDestination.kind === APP_DESTINATION_REF_KIND.session) {
            if (!sessions) return unavailable("unsupported")
            const sessionId = await runEffect(
              sessions.sessionIdForRef(ardenDestination.session_ref)
            )
            if (sessionId === null) return unavailable("not_found")
            const header = await runEffect(sessions.loadHistoryHeader(sessionId))
            if (header === null) return unavailable("not_found")
            const title = header.name?.trim() || "Untitled chat"
            return {
              ...identity,
              status: "resolved",
              title,
              date: undated,
              link: linkTo(
                appDestinationHref({ kind: "session", session_ref: ardenDestination.session_ref })
              )
            }
          }
          if (
            ardenDestination.kind === APP_DESTINATION_REF_KIND.task ||
            ardenDestination.kind === APP_DESTINATION_REF_KIND.taskFile
          ) {
            if (!work) return unavailable("unsupported")
            const task = await runEffect(
              work.get(
                "task_ref" in ardenDestination
                  ? { kind: TASK_ADDRESS.ref, taskRef: ardenDestination.task_ref }
                  : { kind: TASK_ADDRESS.item, itemId: ardenDestination.item_id }
              )
            ).catch(() => null)
            if (task === null) return unavailable("not_found")
            return {
              ...identity,
              status: "resolved",
              title: task.text,
              date: undated,
              link: linkTo(appDestinationHref(ardenDestination))
            }
          }
          if (ardenDestination.kind === APP_DESTINATION_REF_KIND.space) {
            if (!spaces) return unavailable("unsupported")
            const space = await runEffect(
              "space_ref" in ardenDestination
                ? spaces.getByRef(ardenDestination.space_ref, true)
                : spaces.get(ardenDestination.space_id, true)
            )
            if (space === null) return unavailable("not_found")
            return {
              ...identity,
              status: "resolved",
              title: space.name,
              date: undated,
              link: linkTo(appDestinationHref({ kind: "space", space_ref: space.space_ref }))
            }
          }
          if (ardenDestination.kind === APP_DESTINATION_REF_KIND.memory && ardenDestination.path) {
            if (!wiki) return unavailable("unsupported")
            const snapshot = await runEffect(wiki.snapshot())
            const wanted = ardenDestination.path.toLowerCase()
            const record = snapshot.pages.find(
              (page) => page.resource.path.toLowerCase() === wanted
            )
            if (record === undefined) return unavailable("not_found")
            return {
              ...identity,
              status: "resolved",
              title: record.page.title,
              date: undated,
              link: linkTo(memoryHref(record.resource.path))
            }
          }
          if (
            ardenDestination.kind === APP_DESTINATION_REF_KIND.automation &&
            ardenDestination.automation_ref
          ) {
            if (!automations) return unavailable("unsupported")
            const list = await runEffect(automations.list())
            const found = list.find(
              (item) =>
                item.automation_ref === ardenDestination.automation_ref ||
                item.task_id === ardenDestination.automation_ref
            )
            if (found === undefined) return unavailable("not_found")
            return {
              ...identity,
              status: "resolved",
              title: found.name,
              date: undated,
              link: linkTo(automationResource(found).href)
            }
          }
        }
        if (connectionItems && connectionItemRefToken(input.ref) !== undefined) {
          const found = await runEffect(connectionItems.availability(input.ref))
          if (found.kind === CONNECTION_ITEM_AVAILABILITY.available) {
            const detailUrl =
              typeof found.item.detail?.["url"] === "string" ? found.item.detail["url"] : undefined
            return {
              ref: input.ref,
              provider: found.item.source,
              kind: "reference",
              status: "resolved",
              title: found.item.title,
              date: { kind: SOURCE_DATE.dated, at: found.item.receivedAt },
              link: linkTo(detailUrl)
            }
          }
          if (found.kind === CONNECTION_ITEM_AVAILABILITY.expired) return unavailable("not_found")
        }
        if (provider === SOURCE_PROVIDER.arden && kind === SOURCE_PLACE_KIND.automation) {
          if (!automations) return unavailable("unsupported")
          const automation = await runEffect(automations.get(AutomationId.make(input.ref)))
          if (!automation) return unavailable("not_found")
          return {
            ...identity,
            status: "resolved",
            title: automation.name,
            date: undated,
            link: linkTo(automationResource(automation).href)
          }
        }
        if (provider === SOURCE_PROVIDER.arden && kind === SOURCE_PLACE_KIND.run) {
          if (!runs || !sessions) return unavailable("unsupported")
          const run = await runEffect(runs.get(input.ref))
          if (!run) return unavailable("not_found")
          const session = await runEffect(sessions.loadHistoryHeader(run.sessionId))
          const title = session?.name ?? "Run"
          return {
            ...identity,
            status: "resolved",
            title,
            date: { kind: SOURCE_DATE.dated, at: DateTime.formatIso(run.startedAt) },
            link: linkTo(
              session === null ? null : chatTarget({ ...session, turnId: run.turnId }, title).href
            )
          }
        }
        if (provider === SOURCE_PROVIDER.gmail) {
          const isThread = mailKind === GMAIL_REF_KIND.thread
          const ref = parseGmailRef(mailKind, input.ref)
          const url = new URL(
            `${GMAIL_API}/${isThread ? "threads" : "messages"}/${encodeURIComponent(ref.id)}`
          )
          url.searchParams.set("format", "metadata")
          url.searchParams.append("metadataHeaders", "Subject")
          url.searchParams.append("metadataHeaders", "From")
          const response = await googleCall({
            google,
            service: "gmail",
            accountRef: accountKey,
            url: url.href,
            signal: AbortSignal.timeout(5000)
          })
          const item = isThread ? thread(response.value).messages.at(-1) : message(response.value)
          if (!item || (!isThread && item.id !== ref.id) || (isThread && item.threadId !== ref.id))
            return unavailable("not_found")
          const source = emailSource({
            kind: isThread ? "thread" : "message",
            ref: input.ref,
            account: response.account.email,
            threadId: item.threadId,
            subject: header(item.payload, "Subject") ?? "(no subject)",
            from: header(item.payload, "From") ?? "",
            receivedAt: messageDate(item.internalDate),
            use: "found"
          })
          return {
            ...identity,
            status: "resolved",
            title: source.title,
            date: undated,
            link: linkTo(source.href)
          }
        }
        if (drive && accountKey === "") {
          if (web.kind !== PUBLIC_WEB_URL.ok) return unavailable("not_connected")
          const title = await readTitle({ url: web.url.href, title: place?.title ?? "" })
          if (title === null) return unavailable("not_connected")
          return {
            ...identity,
            provider: "drive",
            kind: "document",
            status: "resolved",
            title,
            date: undated,
            link: linkTo(input.ref)
          }
        }
        if (drive) {
          const ref = parseFileRef(input.ref)
          const response = await googleCall({
            google,
            service: "google_drive",
            accountRef: accountKey,
            url: `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(ref.id)}?fields=id,name,webViewLink`,
            signal: AbortSignal.timeout(5000)
          })
          const file = DriveMetadata(response.value)
          if (file.id !== ref.id) return unavailable("not_found")
          return {
            ...identity,
            provider: "drive",
            kind: "document",
            status: "resolved",
            title: file.name,
            date: undated,
            link: linkTo(web.kind === PUBLIC_WEB_URL.ok ? input.ref : file.webViewLink)
          }
        }
        if (web.kind !== PUBLIC_WEB_URL.ok) return unavailable("unsupported")
        const title = await readTitle({ url: web.url.href, title: place?.title ?? "" })
        return title === null
          ? unavailable("unnamed")
          : {
              ...identity,
              status: "resolved",
              title,
              date: undated,
              link: linkTo(href ?? input.ref)
            }
      } catch {
        return unavailable("unavailable")
      }
    }
    const run = (async () => {
      while (active.size >= 4) await Promise.race(active)
      const job = perform()
      active.add(job)
      try {
        return await job
      } finally {
        active.delete(job)
      }
    })()
    pending.set(key, run)
    const value = await run
    pending.delete(key)
    if (cacheable) {
      cache.set(key, { at: currentMillis(), value })
      if (cache.size > 512) cache.delete(cache.keys().next().value ?? "")
    }
    return value
  }
  return {
    read: async (sources) =>
      runEffect(
        Effect.forEach(sources, (source) => Effect.promise(() => readOne(source)), {
          concurrency: 4
        })
      )
  }
}
