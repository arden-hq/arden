import { WIKI_LINK_ANCHOR, WIKI_LINK_LABEL, WIKI_LINK_STATUS } from "@arden-hq/protocol/wiki";
import { readWikiPageLinks, type WikiLink, type WikiPageSummary } from "@/api/wiki";
import { type MemoryLink, type PageLinks } from "@/api/memoryArtifactTypes";
import { loadPages, pageCache, pageForPath } from "@/api/memoryArtifacts";

const MEMORY_LINK_DIRECTION = { outgoing: "outgoing", backlink: "backlink" } as const;
type MemoryLinkDirection = (typeof MEMORY_LINK_DIRECTION)[keyof typeof MEMORY_LINK_DIRECTION];

function mappedLink(
  link: WikiLink,
  current: WikiPageSummary,
  direction: MemoryLinkDirection,
  pagesById: ReadonlyMap<string, WikiPageSummary>
): MemoryLink {
  const source =
    direction === MEMORY_LINK_DIRECTION.outgoing ? current : pagesById.get(link.sourcePageId);
  const resolved =
    link.status === WIKI_LINK_STATUS.resolved ? pagesById.get(link.targetPageId) : undefined;
  const alias = link.label.kind === WIKI_LINK_LABEL.alias ? link.label.alias : null;
  return {
    sourcePath: source?.path ?? current.path,
    target: link.target,
    display: alias ?? link.target,
    heading: link.anchor.kind === WIKI_LINK_ANCHOR.heading ? link.anchor.heading : null,
    context: `[[${link.target}${alias ? `|${alias}` : ""}]]`,
    line: 0,
    column: 0,
    status: link.status,
    resolvedPath: resolved?.path ?? null,
    sourceRevision: source?.version ?? current.version
  };
}

export interface PageLinksParams {
  path: string;
  limit?: number;
  offset?: number;
}

export async function getPageLinks(
  params: PageLinksParams,
  options: { signal?: AbortSignal | undefined } = {}
): Promise<PageLinks> {
  const current = await pageForPath(params.path, options.signal);
  const report = await readWikiPageLinks(current.pageId, { signal: options.signal });
  const linkedPageIds = new Set<string>();
  for (const link of [...report.outgoing, ...report.backlinks]) {
    linkedPageIds.add(link.sourcePageId);
    if (link.status === WIKI_LINK_STATUS.resolved) linkedPageIds.add(link.targetPageId);
  }
  const pagesById = new Map<string, WikiPageSummary>();
  for (const pageId of linkedPageIds) {
    const page = pageCache.getById(pageId);
    if (page) pagesById.set(pageId, page);
  }
  if (pagesById.size < linkedPageIds.size) {
    for (const page of await loadPages(options.signal)) pagesById.set(page.pageId, page);
  }
  const limit = params.limit ?? 100;
  const offset = params.offset ?? 0;
  const outgoing = report.outgoing.map((link) =>
    mappedLink(link, current, MEMORY_LINK_DIRECTION.outgoing, pagesById)
  );
  const backlinks = report.backlinks.map((link) =>
    mappedLink(link, current, MEMORY_LINK_DIRECTION.backlink, pagesById)
  );
  return {
    path: current.path,
    revision: current.version,
    stale: false,
    outgoing: outgoing.slice(offset, offset + limit),
    backlinks: backlinks.slice(offset, offset + limit),
    cameFrom: report.cameFrom,
    unlinked: [],
    totalOutgoing: outgoing.length,
    totalBacklinks: backlinks.length,
    limit,
    offset
  };
}
