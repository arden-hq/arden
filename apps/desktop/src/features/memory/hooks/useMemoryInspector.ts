import { useRef, useState } from "react";
import { getPageHistory } from "@/api/memoryPageEdits";
import { getPageLinks, type KnownLinkPage } from "@/api/memoryPageLinks";
import type {
  MemoryArtifactDetail,
  PageEditHistory,
  PageLinks
} from "@/features/memory/lib/memoryModel";
import { useRetainedWhile } from "@/hooks/useRetainedWhile";
import { readStored, readStoredText, writeStored, writeStoredText } from "@/lib/data/storage";
import { userErrorText } from "@/lib/format/userErrorText";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useLatest } from "@/lib/react/useLatest";
import { useOnMount } from "@/lib/react/useOnMount";

export type MemoryInspectorPane = "links" | "activity";

const OPEN_KEY = "arden.desktop.memory.inspectorOpen";
const PANE_KEY = "arden.desktop.memory.ctxPane";
const LINKS_CACHE_CAP = 32;

interface LinksCache {
  readonly generation: string;
  readonly entries: ReadonlyMap<string, PageLinks>;
}

function putCachedLinks(cache: LinksCache, generation: string, links: PageLinks): LinksCache {
  const next = new Map(cache.generation === generation ? cache.entries : undefined);
  next.delete(links.path);
  next.set(links.path, links);
  if (next.size > LINKS_CACHE_CAP) {
    const oldest = next.keys().next().value;
    if (oldest !== undefined) next.delete(oldest);
  }
  return { generation, entries: next };
}

interface Settled<T> {
  readonly request: string;
  readonly value: T | null;
  readonly error: string | null;
}

export function useMemoryInspector({
  selectedPath,
  selectedRevision,
  artifacts,
  activeDetail,
  visibleDetail,
  contentRefreshKey
}: {
  selectedPath: string | null;
  selectedRevision: string | null;
  artifacts: readonly KnownLinkPage[];
  activeDetail: MemoryArtifactDetail | null;
  visibleDetail: MemoryArtifactDetail | null;
  contentRefreshKey: number;
}): {
  open: boolean;
  pane: MemoryInspectorPane;
  detail: MemoryArtifactDetail | null;
  detailIsCurrent: boolean;
  links: PageLinks | null;
  history: PageEditHistory | null;
  linksLoading: boolean;
  historyLoading: boolean;
  linkError: string | null;
  historyError: string | null;
  setVisible: (visible: boolean) => void;
  openPane: (nextPane: MemoryInspectorPane) => void;
  retryLinks: () => void;
  beginExternalRefresh: () => void;
  acceptExternalRefresh: (path: string, nextHistory: PageEditHistory, nextLinks: PageLinks) => void;
} {
  const [open, setOpen] = useState(() => readStored(OPEN_KEY, (v) => v === true) === true);
  const [pane, setPane] = useState<MemoryInspectorPane>(() => {
    const v = readStoredText(PANE_KEY);
    return v === "links" || v === "activity" ? v : "links";
  });
  const [linksSettled, setLinksSettled] = useState<Settled<PageLinks> | null>(null);
  const [linksCache, setLinksCache] = useState<LinksCache>(() => ({
    generation: "",
    entries: new Map()
  }));
  const [historySettled, setHistorySettled] = useState<Settled<{
    readonly path: string;
    readonly history: PageEditHistory;
  }> | null>(null);
  const [linksRefreshKey, setLinksRefreshKey] = useState(0);
  const linksReqId = useRef(0);
  const historyReqId = useRef(0);

  const setVisible = (visible: boolean) => {
    writeStored(OPEN_KEY, visible);
    setOpen(visible);
  };

  useOnMount(() => () => {
    linksReqId.current += 1;
    historyReqId.current += 1;
  });

  const currentDetail = visibleDetail ?? activeDetail;
  const shouldLoadLinks =
    open || (currentDetail?.path === selectedPath && currentDetail.content.includes("[["));
  const artifactsFingerprint = artifacts
    .map((page) => `${page.path}\u0001${page.revision ?? ""}`)
    .join("\u0002");
  const linksGeneration = `${contentRefreshKey}\u0000${linksRefreshKey}\u0000${artifactsFingerprint}`;
  const cachedLinksEntry =
    selectedPath !== null && linksCache.generation === linksGeneration
      ? linksCache.entries.get(selectedPath)
      : undefined;
  const cachedLinks =
    cachedLinksEntry !== undefined &&
    selectedRevision !== null &&
    cachedLinksEntry.revision === selectedRevision
      ? cachedLinksEntry
      : null;
  const linksRequest = [
    selectedPath,
    shouldLoadLinks,
    contentRefreshKey,
    linksRefreshKey,
    artifactsFingerprint
  ].join("\u0000");
  const settledLinks = linksSettled?.request === linksRequest ? linksSettled : null;
  const links =
    settledLinks ??
    (cachedLinks !== null ? { request: linksRequest, value: cachedLinks, error: null } : null);
  const loadsHistory = Boolean(selectedPath) && open && pane === "activity";
  const historyRequest = [selectedPath, open, pane, contentRefreshKey].join("\u0000");
  const history = historySettled?.request === historyRequest ? historySettled : null;
  const currentRequests = useLatest({
    links: linksRequest,
    history: historyRequest,
    linksGeneration
  });
  const artifactsRef = useLatest(artifacts);

  useAsyncWork(
    (signal) => {
      if (!selectedPath || !shouldLoadLinks || cachedLinks !== null) return;
      const id = ++linksReqId.current;
      return getPageLinks(
        { path: selectedPath, limit: 100, offset: 0, knownPages: artifactsRef.current },
        { signal }
      ).then(
        (value) => {
          if (signal.aborted || linksReqId.current !== id) return;
          setLinksSettled({ request: linksRequest, value, error: null });
          setLinksCache((cur) => putCachedLinks(cur, linksGeneration, value));
        },
        (reason: unknown) =>
          !signal.aborted &&
          linksReqId.current === id &&
          setLinksSettled({ request: linksRequest, value: null, error: userErrorText(reason) })
      );
    },
    [artifactsRef, cachedLinks, linksGeneration, linksRequest, selectedPath, shouldLoadLinks]
  );

  useAsyncWork(
    (signal) => {
      if (!selectedPath || !open || pane !== "activity") return;
      const id = ++historyReqId.current;
      return getPageHistory({ path: selectedPath, limit: 100 }, { signal }).then(
        (value) =>
          !signal.aborted &&
          historyReqId.current === id &&
          setHistorySettled({
            request: historyRequest,
            value: { path: selectedPath, history: value },
            error: null
          }),
        (reason: unknown) =>
          !signal.aborted &&
          historyReqId.current === id &&
          setHistorySettled({
            request: historyRequest,
            value: null,
            error: userErrorText(reason)
          })
      );
    },
    [historyRequest]
  );

  const retainedDetail = useRetainedWhile(Boolean(visibleDetail), visibleDetail);
  const detail = visibleDetail ?? (selectedPath ? (retainedDetail ?? null) : null);

  return {
    open,
    pane,
    detail,
    detailIsCurrent: detail?.path === selectedPath,
    links: links?.value?.path === selectedPath ? links.value : null,
    history: history?.value?.path === selectedPath ? history.value.history : null,
    linksLoading: Boolean(selectedPath) && shouldLoadLinks && links === null,
    historyLoading: loadsHistory && history === null,
    linkError: links?.error ?? null,
    historyError: history?.error ?? null,
    setVisible,
    openPane: (nextPane: MemoryInspectorPane) => {
      writeStoredText(PANE_KEY, nextPane);
      setPane(nextPane);
      setVisible(true);
    },
    retryLinks: () => setLinksRefreshKey((k) => k + 1),
    beginExternalRefresh: () => {
      linksReqId.current += 1;
      historyReqId.current += 1;
    },
    acceptExternalRefresh: (path: string, nextHistory: PageEditHistory, nextLinks: PageLinks) => {
      const reqs = currentRequests.current;
      setHistorySettled({
        request: reqs.history,
        value: { path, history: nextHistory },
        error: null
      });
      setLinksSettled({ request: reqs.links, value: nextLinks, error: null });
      setLinksCache((cur) => putCachedLinks(cur, reqs.linksGeneration, nextLinks));
    }
  };
}
