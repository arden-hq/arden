import type { ValueTable } from "@/lib/valueTable";
import {
  LOCAL_MODELS_FREE_SPACE,
  type LocalModelInstall,
  type LocalModelsStatus
} from "@arden-hq/protocol/local-models";
import {
  LOCAL_MODEL_INSTALL_REASON,
  LOCAL_MODEL_INSTALL_STATE
} from "@/lib/protocolValues/local-models";
import { SEARCH_REINDEX_KIND } from "@/features/settings/lib/searchModel";

export const MODEL_DOWNLOAD_FAILURE = { hash: "hash", net: "net" } as const;
type ModelDownloadFailure = (typeof MODEL_DOWNLOAD_FAILURE)[keyof typeof MODEL_DOWNLOAD_FAILURE];

export type ModelDownload =
  | { readonly kind: "none" }
  | { readonly kind: "downloading"; readonly pct: number }
  | { readonly kind: "stopped"; readonly pct: number }
  | { readonly kind: "installed" }
  | { readonly kind: "failed"; readonly reason: ModelDownloadFailure; readonly pct: number }
  | { readonly kind: "no_space"; readonly neededBytes: number; readonly freeBytes: number };

export const MODEL_DOWNLOAD_KIND: ValueTable<ModelDownload["kind"]> = {
  failed: "failed",
  stopped: "stopped",
  none: "none",
  downloading: "downloading",
  noSpace: "no_space",
  installed: "installed"
};

export const freeBytesOf = (status: LocalModelsStatus | undefined): number | null =>
  status?.freeSpace.kind === LOCAL_MODELS_FREE_SPACE.measured ? status.freeSpace.bytes : null;

const pctOf = (received: number, total: number): number =>
  total === 0 ? 0 : Math.min(100, (100 * received) / total);

export function downloadOf(install: LocalModelInstall, freeBytes: number | null): ModelDownload {
  switch (install.state) {
    case LOCAL_MODEL_INSTALL_STATE.absent:
      return { kind: "none" };
    case LOCAL_MODEL_INSTALL_STATE.downloading:
    case LOCAL_MODEL_INSTALL_STATE.stopped:
      return { kind: install.state, pct: pctOf(install.receivedBytes, install.totalBytes) };
    case LOCAL_MODEL_INSTALL_STATE.failed:
      if (install.reason === LOCAL_MODEL_INSTALL_REASON.disk)
        return {
          kind: "no_space",
          neededBytes: install.totalBytes - install.receivedBytes,
          freeBytes: freeBytes ?? 0
        };
      return {
        kind: "failed",
        reason:
          install.reason === LOCAL_MODEL_INSTALL_REASON.hash
            ? MODEL_DOWNLOAD_FAILURE.hash
            : MODEL_DOWNLOAD_FAILURE.net,
        pct: pctOf(install.receivedBytes, install.totalBytes)
      };
    case LOCAL_MODEL_INSTALL_STATE.noSpace:
      return { kind: "no_space", neededBytes: install.neededBytes, freeBytes: install.freeBytes };
    case LOCAL_MODEL_INSTALL_STATE.installed:
      return { kind: "installed" };
  }
}

export const SEARCH_ROW_ACTION = {
  download: "download",
  stop: "stop",
  resume: "resume",
  retry: "retry",
  storage: "storage",
  use: "use",
  remove: "remove"
} as const;
export type SearchRowAction = (typeof SEARCH_ROW_ACTION)[keyof typeof SEARCH_ROW_ACTION];

export const SEARCH_ROW_STATUS = {
  downloading: "downloading",
  stopped: "stopped",
  downloadFailed: "download_failed",
  notEnoughSpace: "not_enough_space",
  inUse: "in_use",
  indexing: "indexing",
  indexKept: "index_kept"
} as const;
export type SearchRowStatus = (typeof SEARCH_ROW_STATUS)[keyof typeof SEARCH_ROW_STATUS];

export interface SearchRow {
  readonly status: SearchRowStatus | undefined;
  readonly actions: ReadonlyArray<SearchRowAction>;
}

export function searchRowOf({
  download,
  inUse,
  reindex,
  kept,
  tight
}: {
  readonly download: ModelDownload;
  readonly inUse: boolean;
  readonly reindex: SearchRowOfReindex | undefined;
  readonly kept: boolean;
  readonly tight: boolean;
}): SearchRow {
  switch (download.kind) {
    case MODEL_DOWNLOAD_KIND.none:
      return { status: undefined, actions: ["download"] };
    case MODEL_DOWNLOAD_KIND.downloading:
      return { status: "downloading", actions: ["stop"] };
    case MODEL_DOWNLOAD_KIND.stopped:
      return { status: "stopped", actions: ["resume"] };
    case MODEL_DOWNLOAD_KIND.failed:
      return { status: "download_failed", actions: ["retry"] };
    case MODEL_DOWNLOAD_KIND.noSpace:
      return { status: "not_enough_space", actions: ["storage"] };
    case MODEL_DOWNLOAD_KIND.installed:
      if (inUse) return { status: "in_use", actions: [] };
      if (reindex !== undefined)
        return {
          status: reindex === SEARCH_REINDEX_KIND.run ? "indexing" : undefined,
          actions: []
        };
      if (tight) return { status: "not_enough_space", actions: ["storage", "remove"] };
      return { status: kept ? "index_kept" : undefined, actions: ["use", "remove"] };
  }
}

type SearchRowOfReindex = (typeof SEARCH_REINDEX_KIND)[keyof typeof SEARCH_REINDEX_KIND];
