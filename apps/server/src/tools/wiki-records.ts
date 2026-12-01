import { normalizeLegacySourceRefs } from "@arden-hq/protocol/destinations"
import type { WikiPage } from "@arden-hq/protocol/wiki"

import { memoryHref } from "../lib/memory-link.js"
import { markedProducer } from "../wiki/collections.js"
import type { PageRecord } from "../wiki/snapshot.js"
import { appliedReceipt, type CallIdentity } from "./call-receipt.js"
import type { ServerRunContext } from "./run-context.js"
import { passage } from "./source-passage.js"
import { toolRefusal } from "./tool-failure.js"

export const MAX_PAGE_SOURCES = 50

export interface MemorySourceRef {
  readonly excerpt?: string
  readonly provider: string
  readonly kind: string
  readonly ref: string
  readonly title: string
  readonly use: "read" | "found"
  readonly href: string
}

export const memorySource = (page: {
  readonly path: string
  readonly title: string
  readonly use: "read" | "found"
  readonly body?: string
}): MemorySourceRef => {
  const paragraph = page.body
    ?.split(/\n\s*\n/)
    .map((block) => block.trim())
    .find(
      (block) =>
        block.length >= 40 &&
        !block.startsWith("#") &&
        !block.startsWith("|") &&
        !block.startsWith("```")
    )
  const excerpt = paragraph === undefined ? undefined : passage(paragraph)
  return {
    provider: "memory",
    kind: "page",
    ref: page.path,
    title: page.title,
    use: page.use,
    href: memoryHref(page.path),
    ...(excerpt === undefined ? {} : { excerpt })
  }
}

export const pageSource = (record: PageRecord, use: "read" | "found"): MemorySourceRef =>
  memorySource({ path: record.resource.path, title: record.page.title, use })

const versionedEntry = (page: {
  readonly pageId: string
  readonly path: string
  readonly title: string
  readonly beforeVersion: string
  readonly afterVersion: string
}) => ({
  kind: "versioned_resource" as const,
  resourceRef: `memory:${page.pageId}`,
  beforeVersion: page.beforeVersion,
  afterVersion: page.afterVersion,
  domain: "memory" as const,
  title: page.title,
  href: memoryHref(page.path)
})

export const pageReceipt = ({
  ctx,
  page,
  beforeVersion
}: {
  readonly ctx: CallIdentity
  readonly page: {
    readonly pageId: string
    readonly path: string
    readonly title: string
    readonly version: string
  }
  readonly beforeVersion: string
}): Readonly<Record<string, unknown>> =>
  appliedReceipt(ctx, versionedEntry({ ...page, beforeVersion, afterVersion: page.version }))

export const pagesReceipt = (
  ctx: CallIdentity,
  pages: ReadonlyArray<{
    readonly pageId: string
    readonly path: string
    readonly title: string
    readonly beforeVersion: string
    readonly afterVersion: string
  }>
): Readonly<Record<string, unknown>> | undefined => {
  const changed = pages.filter((page) => page.beforeVersion !== page.afterVersion)
  return changed.length === 0 ? undefined : appliedReceipt(ctx, changed.map(versionedEntry))
}

export const directoryReceipt = (
  ctx: CallIdentity,
  page: { readonly pageId: string; readonly path: string; readonly title: string }
): Readonly<Record<string, unknown>> =>
  appliedReceipt(ctx, {
    kind: "target",
    resourceRef: `memory:${page.pageId}`,
    domain: "memory",
    title: page.title,
    href: memoryHref(page.path)
  })

export const requireObserved = (ctx: ServerRunContext, record: PageRecord): string => {
  const observed = ctx.observations.observed(record.page.pageId)
  if (observed !== undefined) return observed
  throw toolRefusal(`Read ${record.resource.path} before changing it, then retry.`, "Read required")
}

export const reportProvenanceLines = (
  record: PageRecord,
  options?: { readonly producerName?: string | undefined }
): ReadonlyArray<string> => {
  const producer = markedProducer(record.page)
  const producerLabel = options?.producerName?.trim()
  const rawSources = Array.isArray(record.page.metadata["source_refs"])
    ? record.page.metadata["source_refs"].filter((ref): ref is string => typeof ref === "string")
    : []
  const cleanedSources = normalizeLegacySourceRefs(rawSources).slice(0, 30)
  return [
    ...(typeof record.page.metadata["observation_period"] === "string"
      ? [`Observation period: ${record.page.metadata["observation_period"]}`]
      : []),
    ...(producer === undefined || producerLabel === undefined || producerLabel.length === 0
      ? []
      : [`Producer Automation: ${producerLabel}`]),
    ...(cleanedSources.length > 0 ? ["Original source references:", ...cleanedSources] : [])
  ]
}

export const pageData = (
  record: PageRecord
): {
  path: string
  title: string
  aliases: string[]
  lifecycle: "active" | "redirect"
} => ({
  path: record.resource.path,
  title: record.page.title,
  aliases: [...record.page.aliases],
  lifecycle: record.page.lifecycle
})

export const writtenPageData = (page: {
  readonly path: string
  readonly title: string
  readonly aliases: ReadonlyArray<string>
  readonly lifecycle: WikiPage["lifecycle"]
}): { path: string; title: string; aliases: string[]; lifecycle: string } => ({
  path: page.path,
  title: page.title,
  aliases: [...page.aliases],
  lifecycle: page.lifecycle.kind
})
