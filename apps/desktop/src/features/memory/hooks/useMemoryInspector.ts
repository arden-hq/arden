import { useCallback, useRef, useState } from "react";
import { getPageHistory } from "@/api/memoryPageEdits";
import { getPageLinks } from "@/api/memoryPageLinks";
import {
  loadMemoryInspectorPane,
  type MemoryInspectorPane,
  persistMemoryInspectorPane,
  INSPECTOR_PANE
} from "@/features/memory/components/memoryInspectorPane";
import type {
  MemoryArtifactDetail,
  PageEditHistory,
  PageLinks
} from "@/features/memory/lib/notebookTypes";
import { useLatest } from "@/lib/react/useLatest";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useRetainedWhile } from "@/hooks/useRetainedWhile";
import { readStored, writeStored } from "@/lib/data/storage";
import { userErrorText } from "@/lib/format/userErrorText";
import { useOnMount } from "@/lib/react/useOnMount";

const INSPECTOR_OPEN_KEY = "arden.desktop.memory.inspectorOpen";

function loadInspectorOpen(): boolean {
  return readStored(INSPECTOR_OPEN_KEY, (value) => value === true) === true;
}

function persistInspectorOpen(value: boolean): void {
  writeStored(INSPECTOR_OPEN_KEY, value);
}

interface Settled<T> {
  readonly request: string;
  readonly value: T | null;
  readonly error: string | null;
}

interface UseMemoryInspectorOptions {
  selectedPath: string | null;
  activeDetail: MemoryArtifactDetail | null;
  visibleDetail: MemoryArtifactDetail | null;
  contentRefreshKey: number;
}

export type UseMemoryInspectorResult = {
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
  acceptExternalRefresh: (path: string, history: PageEditHistory, links: PageLinks) => void;
};

export function useMemoryInspector({
  selectedPath,
  activeDetail,
  visibleDetail,
  contentRefreshKey
}: UseMemoryInspectorOptions): UseMemoryInspectorResult {
  const [open, setOpen] = useState(loadInspectorOpen);
  const [pane, setPane] = useState<MemoryInspectorPane>(loadMemoryInspectorPane);
  const [linksSettled, setLinksSettled] = useState<Settled<PageLinks> | null>(null);
  const [historySettled, setHistorySettled] = useState<Settled<{
    readonly path: string;
    readonly history: PageEditHistory;
  }> | null>(null);
  const [linksRefreshKey, setLinksRefreshKey] = useState(0);
  const linksRequestId = useRef(0);
  const historyRequestId = useRef(0);

  const setVisible = useCallback((visible: boolean) => {
    persistInspectorOpen(visible);
    setOpen(visible);
  }, []);

  const openPane = useCallback(
    (nextPane: MemoryInspectorPane) => {
      persistMemoryInspectorPane(nextPane);
      setPane(nextPane);
      setVisible(true);
    },
    [setVisible]
  );

  const retryLinks = useCallback(() => {
    setLinksRefreshKey((key) => key + 1);
  }, []);

  useOnMount(() => () => {
    linksRequestId.current += 1;
    historyRequestId.current += 1;
  });

  const shouldLoadLinks =
    open || (activeDetail?.path === selectedPath && activeDetail.content.includes("[["));
  const loadsLinks = Boolean(selectedPath) && shouldLoadLinks;
  const linksRequest = [selectedPath, shouldLoadLinks, contentRefreshKey, linksRefreshKey].join(
    "\u0000"
  );
  const links = linksSettled?.request === linksRequest ? linksSettled : null;
  const loadsHistory = Boolean(selectedPath) && open && pane === INSPECTOR_PANE.activity;
  const historyRequest = [selectedPath, open, pane, contentRefreshKey].join("\u0000");
  const history = historySettled?.request === historyRequest ? historySettled : null;
  const currentRequests = useLatest({ links: linksRequest, history: historyRequest });

  useAsyncWork(
    (signal) => {
      if (!selectedPath || !shouldLoadLinks) return;
      const requestId = ++linksRequestId.current;
      const settle = (value: PageLinks | null, error: string | null) => {
        if (!signal.aborted && linksRequestId.current === requestId)
          setLinksSettled({ request: linksRequest, value, error });
      };
      return getPageLinks({ path: selectedPath, limit: 100, offset: 0 }, { signal })
        .then((links) => settle(links, null))
        .catch((reason) => settle(null, userErrorText(reason)));
    },
    [linksRequest]
  );

  useAsyncWork(
    (signal) => {
      if (!selectedPath || !open || pane !== INSPECTOR_PANE.activity) return;
      const requestId = ++historyRequestId.current;
      const settle = (value: PageEditHistory | null, error: string | null) => {
        if (!signal.aborted && historyRequestId.current === requestId)
          setHistorySettled({
            request: historyRequest,
            value: value === null ? null : { path: selectedPath, history: value },
            error
          });
      };
      return getPageHistory({ path: selectedPath, limit: 100 }, { signal })
        .then((history) => settle(history, null))
        .catch((reason) => settle(null, userErrorText(reason)));
    },
    [historyRequest]
  );

  const retainedDetail = useRetainedWhile(Boolean(visibleDetail), visibleDetail);
  const detail = visibleDetail ?? (selectedPath ? (retainedDetail ?? null) : null);

  const beginExternalRefresh = useCallback(() => {
    linksRequestId.current += 1;
    historyRequestId.current += 1;
  }, []);

  const acceptExternalRefresh = useCallback(
    (path: string, history: PageEditHistory, links: PageLinks) => {
      const requests = currentRequests.current;
      setHistorySettled({ request: requests.history, value: { path, history }, error: null });
      setLinksSettled({ request: requests.links, value: links, error: null });
    },
    [currentRequests]
  );

  return {
    open,
    pane,
    detail,
    detailIsCurrent: detail?.path === selectedPath,
    links: links?.value?.path === selectedPath ? links.value : null,
    history: history?.value?.path === selectedPath ? history.value.history : null,
    linksLoading: loadsLinks && links === null,
    historyLoading: loadsHistory && history === null,
    linkError: links?.error ?? null,
    historyError: history?.error ?? null,
    setVisible,
    openPane,
    retryLinks,
    beginExternalRefresh,
    acceptExternalRefresh
  };
}
