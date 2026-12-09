import { WIKI_REPORT_FIELDS } from "@arden-hq/protocol/wiki"
import {
  markedProducer,
  PAGE_KIND,
  pageKind,
  RECORD_PRODUCER,
  recordFolders,
  type PageKind
} from "./collections.js"
import type { PageRecord } from "./snapshot.js"

const hasReportMetadata = (record: PageRecord): boolean => {
  const period = record.page.metadata[WIKI_REPORT_FIELDS.period]
  const sources = record.page.metadata[WIKI_REPORT_FIELDS.sources]
  return (
    (typeof period === "string" && period.trim().length > 0) ||
    (Array.isArray(sources) && sources.length > 0)
  )
}

export const pageKindMap = (active: ReadonlyArray<PageRecord>): ReadonlyMap<string, PageKind> => {
  const folders = recordFolders(active)
  return new Map(
    active.map((record) => [record.page.pageId, pageKind(folders, record.resource.path)] as const)
  )
}

export const pageProvenanceLabel = (record: PageRecord, kind: PageKind): string => {
  if (kind.kind !== PAGE_KIND.knowledge) {
    switch (kind.folder.producer.kind) {
      case RECORD_PRODUCER.import:
        return kind.kind === PAGE_KIND.contract
          ? "imported collection contract (external reference, not user-authored Memory)"
          : "imported page (external reference, not user-authored Memory)"
      case RECORD_PRODUCER.automation:
        return kind.kind === PAGE_KIND.contract
          ? `automation report collection contract (${kind.folder.directory}/, producer: ${kind.folder.producer.automationId}; not user-authored Memory)`
          : `automation report (${kind.folder.directory}/, producer: ${kind.folder.producer.automationId}; derived from recorded activity and external sources, not user-authored Memory)`
    }
  }
  const producer = markedProducer(record.page)
  if (producer !== undefined)
    return `automation report (producer: ${producer}; derived from recorded activity and external sources, not user-authored Memory)`
  if (hasReportMetadata(record))
    return "retained report (derived evidence, not user-authored Memory)"
  return "user-owned Memory page"
}
