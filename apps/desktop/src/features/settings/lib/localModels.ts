import type { LocalModelInstall } from "@arden-hq/protocol/local-models";

export type ModelDownload =
  | { readonly kind: "none" }
  | { readonly kind: "downloading"; readonly pct: number }
  | { readonly kind: "stopped"; readonly pct: number }
  | { readonly kind: "installed" }
  | { readonly kind: "failed"; readonly reason: "hash" | "net"; readonly pct: number }
  | { readonly kind: "no_space"; readonly neededBytes: number; readonly freeBytes: number };

const pctOf = (received: number, total: number): number =>
  total === 0 ? 0 : Math.min(100, (100 * received) / total);

export function downloadOf(install: LocalModelInstall, freeBytes: number | null): ModelDownload {
  switch (install.state) {
    case "absent":
      return { kind: "none" };
    case "downloading":
    case "stopped":
      return { kind: install.state, pct: pctOf(install.receivedBytes, install.totalBytes) };
    case "failed":
      if (install.reason === "disk")
        return {
          kind: "no_space",
          neededBytes: install.totalBytes - install.receivedBytes,
          freeBytes: freeBytes ?? 0
        };
      return {
        kind: "failed",
        reason: install.reason === "hash" ? "hash" : "net",
        pct: pctOf(install.receivedBytes, install.totalBytes)
      };
    case "no_space":
      return { kind: "no_space", neededBytes: install.neededBytes, freeBytes: install.freeBytes };
    case "installed":
      return { kind: "installed" };
  }
}

export type SearchRowAction =
  | "download"
  | "stop"
  | "resume"
  | "retry"
  | "storage"
  | "use"
  | "remove";

export type SearchRowStatus =
  | "downloading"
  | "stopped"
  | "download_failed"
  | "not_enough_space"
  | "in_use"
  | "indexing"
  | "index_kept";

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
  readonly reindex: "run" | "pause" | "fail" | undefined;
  readonly kept: boolean;
  readonly tight: boolean;
}): SearchRow {
  switch (download.kind) {
    case "none":
      return { status: undefined, actions: ["download"] };
    case "downloading":
      return { status: "downloading", actions: ["stop"] };
    case "stopped":
      return { status: "stopped", actions: ["resume"] };
    case "failed":
      return { status: "download_failed", actions: ["retry"] };
    case "no_space":
      return { status: "not_enough_space", actions: ["storage"] };
    case "installed":
      if (inUse) return { status: "in_use", actions: [] };
      if (reindex !== undefined)
        return { status: reindex === "run" ? "indexing" : undefined, actions: [] };
      if (tight) return { status: "not_enough_space", actions: ["storage", "remove"] };
      return { status: kept ? "index_kept" : undefined, actions: ["use", "remove"] };
  }
}
