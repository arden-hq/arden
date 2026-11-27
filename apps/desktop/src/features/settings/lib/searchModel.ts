import {
  EMBEDDING_ETA,
  EMBEDDING_MODEL_REF,
  type EmbeddingIndexStatus,
  type EmbeddingModelRef
} from "@arden-hq/protocol/embeddings";
import {
  LOCAL_MODELS_FREE_SPACE,
  type LocalModelInstall,
  type LocalModelsStatus
} from "@arden-hq/protocol/local-models";
import { SEARCH_ENDPOINT_MODEL_ID } from "@arden-hq/protocol/model-endpoints";

export type ModelDownload =
  | { readonly kind: "none" }
  | { readonly kind: "downloading"; readonly pct: number }
  | { readonly kind: "stopped"; readonly pct: number }
  | { readonly kind: "installed" }
  | { readonly kind: "failed"; readonly reason: "hash" | "net"; readonly pct: number }
  | { readonly kind: "no_space"; readonly neededBytes: number; readonly freeBytes: number };

export interface SearchReindex {
  readonly kind: "run" | "pause" | "fail";
  readonly to: string;
  readonly done: number;
  readonly total: number;
  readonly loading: boolean;
  readonly etaSeconds: number | undefined;
}

export interface SearchView {
  readonly active: string | undefined;
  readonly unavailable: string | undefined;
  readonly indexed: string | undefined;
  readonly reindex: SearchReindex | undefined;
  readonly keptOff: string | undefined;
  readonly totalPages: number | undefined;
  readonly indexBytes: ReadonlyMap<string, number>;
  readonly dimensions: ReadonlyMap<string, number>;
}

export type SearchSource = "off" | "local" | "endpoint";

export const freeBytesOf = (status: LocalModelsStatus | undefined): number | null =>
  status?.free_space.kind === LOCAL_MODELS_FREE_SPACE.measured ? status.free_space.bytes : null;

const pctOf = (received: number, total: number) =>
  total === 0 ? 0 : Math.min(100, (100 * received) / total);

export function downloadOf(install: LocalModelInstall, freeBytes: number | null): ModelDownload {
  switch (install.state) {
    case "absent":
      return { kind: "none" };
    case "installed":
      return { kind: "installed" };
    case "no_space":
      return { kind: "no_space", neededBytes: install.needed_bytes, freeBytes: install.free_bytes };
    case "downloading":
    case "stopped":
      return { kind: install.state, pct: pctOf(install.received_bytes, install.total_bytes) };
    case "failed":
      if (install.reason === "disk")
        return {
          kind: "no_space",
          neededBytes: install.total_bytes - install.received_bytes,
          freeBytes: freeBytes ?? 0
        };
      return {
        kind: "failed",
        reason: install.reason === "hash" ? "hash" : "net",
        pct: pctOf(install.received_bytes, install.total_bytes)
      };
  }
}

const modelOf = (ref: EmbeddingModelRef): string | undefined =>
  ref.kind === EMBEDDING_MODEL_REF.model ? ref.model_id : undefined;

export function searchView(status: EmbeddingIndexStatus): SearchView {
  const empty: SearchView = {
    active: undefined,
    unavailable: undefined,
    indexed: undefined,
    reindex: undefined,
    keptOff: undefined,
    totalPages: undefined,
    indexBytes: new Map(status.indexes.map((i) => [i.model_id, i.bytes] as const)),
    dimensions: new Map(status.models.map((m) => [m.model_id, m.dimensions] as const))
  };
  if (status.state === "off") {
    const kept = modelOf(status.kept);
    return { ...empty, indexed: kept, keptOff: kept };
  }
  if (status.state === "unavailable") return { ...empty, unavailable: status.model_id };
  if (
    status.state === "done" ||
    (status.state === "failed" &&
      status.previous.kind === EMBEDDING_MODEL_REF.none &&
      status.indexed_pages >= status.total_pages)
  ) {
    return {
      ...empty,
      active: status.model_id,
      indexed: status.model_id,
      totalPages: status.total_pages
    };
  }
  const prev = modelOf(status.previous);
  let kind: SearchReindex["kind"] = "fail";
  if (status.state === "indexing") kind = "run";
  else if (status.state === "paused") kind = "pause";
  return {
    ...empty,
    active: prev,
    indexed: prev,
    totalPages: status.total_pages,
    reindex: {
      kind,
      to: status.model_id,
      done: status.indexed_pages,
      total: status.total_pages,
      loading: status.state === "indexing" && status.phase === "loading",
      etaSeconds:
        status.state === "indexing" && status.eta.kind === EMBEDDING_ETA.estimated
          ? status.eta.seconds
          : undefined
    }
  };
}

export function indexEstimate(view: SearchView, modelId: string): number | undefined {
  const own = view.indexBytes.get(modelId);
  if (own !== undefined) return own;
  if (view.indexed === undefined) return undefined;
  const bytes = view.indexBytes.get(view.indexed);
  const fromDims = view.dimensions.get(view.indexed);
  const toDims = view.dimensions.get(modelId);
  return bytes === undefined || fromDims === undefined || toDims === undefined
    ? undefined
    : Math.round((bytes * toDims) / fromDims);
}

export function searchSourceOf(view: SearchView): SearchSource {
  const chosen = view.reindex?.to ?? view.active ?? view.unavailable;
  if (chosen === undefined) return "off";
  return chosen === SEARCH_ENDPOINT_MODEL_ID ? "endpoint" : "local";
}
