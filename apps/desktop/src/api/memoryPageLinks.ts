import { WIKI_LINK_ANCHOR, WIKI_LINK_LABEL, WIKI_LINK_STATUS } from "@arden-hq/protocol/wiki";
import { readWikiPageLinks, type WikiLink, type WikiPageSummary } from "@/api/wiki";
import { type MemoryLink, type PageLinks } from "@/api/memoryArtifactTypes";
import { loadPages, resolvePageOrThrow } from "@/api/memoryArtifacts";

type MemoryLinkDirection = "outgoing" | "backlink";

type LinkPageRef = {
  readonly pageId: string;
  readonly path: string;
  readonly version: string;
};

export interface KnownLinkPage {
  readonly pageId?: string | null | undefined;
  readonly path: string;
  readonly revision: string | null;
}

function mappedLink(
  link: WikiLink,
  current: LinkPageRef,
  direction: MemoryLinkDirection,
  pagesById: ReadonlyMap<string, LinkPageRef>
): MemoryLink {
  const source = direction === "outgoing" ? current : pagesById.get(link.sourcePageId);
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
  knownPages?: readonly KnownLinkPage[] | undefined;
}

export async function getPageLinks(
  params: PageLinksParams,
  options: { signal?: AbortSignal | undefined } = {}
): Promise<PageLinks> {
  const knownCurrent = params.knownPages?.find(
    (page): page is KnownLinkPage & { readonly pageId: string; readonly revision: string } =>
      page.path === params.path && page.pageId != null && page.revision !== null
  );
  let current: LinkPageRef;
  let pagesById: Map<string, LinkPageRef>;
  const usedKnownPages = knownCurrent !== undefined && params.knownPages !== undefined;
  if (usedKnownPages && params.knownPages !== undefined) {
    current = {
      pageId: knownCurrent.pageId,
      path: knownCurrent.path,
      version: knownCurrent.revision
    };
    pagesById = new Map();
    for (const page of params.knownPages) {
      if (page.pageId != null && page.revision !== null)
        pagesById.set(page.pageId, {
          pageId: page.pageId,
          path: page.path,
          version: page.revision
        });
    }
  } else {
    const pages: readonly WikiPageSummary[] = await loadPages(options.signal);
    const resolved = resolvePageOrThrow(pages, params.path);
    current = resolved;
    pagesById = new Map(pages.map((page) => [page.pageId, page]));
  }
  const report = await readWikiPageLinks(current.pageId, { signal: options.signal });
  if (usedKnownPages) {
    const missingRef =
      report.backlinks.some((link) => !pagesById.has(link.sourcePageId)) ||
      report.outgoing.some(
        (link) => link.status === WIKI_LINK_STATUS.resolved && !pagesById.has(link.targetPageId)
      );
    if (missingRef) {
      const pages: readonly WikiPageSummary[] = await loadPages(options.signal);
      pagesById = new Map(pages.map((page) => [page.pageId, page]));
    }
  }
  const limit = params.limit ?? 100;
  const offset = params.offset ?? 0;
  const outgoing = report.outgoing.map((link) => mappedLink(link, current, "outgoing", pagesById));
  const backlinks = report.backlinks.map((link) =>
    mappedLink(link, current, "backlink", pagesById)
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
