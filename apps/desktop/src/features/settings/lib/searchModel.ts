import type { EmbeddingIndexStatus } from "@arden-hq/protocol/embeddings";
import { SEARCH_ENDPOINT_MODEL_ID } from "@arden-hq/protocol/model-endpoints";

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

export function searchView(status: EmbeddingIndexStatus): SearchView {
  const indexBytes = new Map(status.indexes.map((index) => [index.modelId, index.bytes] as const));
  const dimensions = new Map(
    status.models.map((model) => [model.modelId, model.dimensions] as const)
  );
  const base = { indexBytes, dimensions, unavailable: undefined };
  switch (status.state) {
    case "idle": {
      const kept = status.keptModelId ?? undefined;
      return {
        ...base,
        unavailable: status.unavailableModelId ?? undefined,
        active: undefined,
        indexed: kept,
        reindex: undefined,
        keptOff: kept,
        totalPages: undefined
      };
    }
    case "done":
      return {
        ...base,
        active: status.modelId,
        indexed: status.modelId,
        reindex: undefined,
        keptOff: undefined,
        totalPages: status.totalPages
      };
    case "indexing":
    case "paused":
      return {
        ...base,
        active: status.previousModelId ?? undefined,
        indexed: status.previousModelId ?? undefined,
        reindex: {
          kind: status.state === "indexing" ? "run" : "pause",
          to: status.modelId,
          done: status.indexedPages,
          total: status.totalPages,
          loading: status.state === "indexing" && status.phase === "loading",
          etaSeconds: status.etaSeconds ?? undefined
        },
        keptOff: undefined,
        totalPages: status.totalPages
      };
    case "failed": {
      if (status.previousModelId === null && status.indexedPages >= status.totalPages)
        return {
          ...base,
          active: status.modelId,
          indexed: status.modelId,
          reindex: undefined,
          keptOff: undefined,
          totalPages: status.totalPages
        };
      return {
        ...base,
        active: status.previousModelId ?? undefined,
        indexed: status.previousModelId ?? undefined,
        reindex: {
          kind: "fail",
          to: status.modelId,
          done: status.indexedPages,
          total: status.totalPages,
          loading: false,
          etaSeconds: undefined
        },
        keptOff: undefined,
        totalPages: status.totalPages
      };
    }
  }
}

export function indexEstimate(view: SearchView, modelId: string): number | undefined {
  const own = view.indexBytes.get(modelId);
  if (own !== undefined) return own;
  const from = view.indexed;
  if (from === undefined) return undefined;
  const bytes = view.indexBytes.get(from);
  const fromDims = view.dimensions.get(from);
  const toDims = view.dimensions.get(modelId);
  if (bytes === undefined || fromDims === undefined || toDims === undefined) return undefined;
  return Math.round((bytes * toDims) / fromDims);
}

export type SearchSource = "local" | "endpoint" | "off";

export function searchSourceOf(view: SearchView): SearchSource {
  const chosen = view.reindex?.to ?? view.active ?? view.unavailable;
  if (chosen === undefined) return "off";
  return chosen === SEARCH_ENDPOINT_MODEL_ID ? "endpoint" : "local";
}
