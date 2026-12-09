import {
  markedProducer,
  PAGE_KIND,
  pageKind,
  RECORD_PRODUCER,
  recordFolders,
  type PageKind
} from "./collections.js"
import type { PageRecord } from "./snapshot.js"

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
  if (record.resource.path.toLowerCase().startsWith("sources/"))
    return "retained report (sources/; derived evidence, not user-authored Memory)"
  return "user-owned Memory page"
}
