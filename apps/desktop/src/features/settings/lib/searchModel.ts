import {
  EMBEDDING_ETA,
  EMBEDDING_MODEL_REF,
  type EmbeddingIndexStatus,
  type EmbeddingModelRef
} from "@arden-hq/protocol/embeddings";
import { SEARCH_ENDPOINT_MODEL_ID } from "@arden-hq/protocol/model-endpoints";

export interface SearchReindex {
  readonly kind: SearchReindexKind;
  readonly to: string;
  readonly done: number;
  readonly total: number;
  readonly loading: boolean;
  readonly etaSeconds: number | undefined;
}

type SearchReindexKind = "run" | "pause" | "fail";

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

const modelOf = (ref: EmbeddingModelRef): string | undefined =>
  ref.kind === EMBEDDING_MODEL_REF.model ? ref.modelId : undefined;

export function searchView(status: EmbeddingIndexStatus): SearchView {
  const indexBytes = new Map(status.indexes.map((index) => [index.modelId, index.bytes] as const));
  const dimensions = new Map(
    status.models.map((model) => [model.modelId, model.dimensions] as const)
  );
  const base = { indexBytes, dimensions, unavailable: undefined };
  switch (status.state) {
    case "off": {
      const kept = modelOf(status.kept);
      return {
        ...base,
        active: undefined,
        indexed: kept,
        reindex: undefined,
        keptOff: kept,
        totalPages: undefined
      };
    }
    case "unavailable":
      return {
        ...base,
        unavailable: status.modelId,
        active: undefined,
        indexed: undefined,
        reindex: undefined,
        keptOff: undefined,
        totalPages: undefined
      };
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
        active: modelOf(status.previous),
        indexed: modelOf(status.previous),
        reindex: {
          kind: status.state === "indexing" ? "run" : "pause",
          to: status.modelId,
          done: status.indexedPages,
          total: status.totalPages,
          loading: status.state === "indexing" && status.phase === "loading",
          etaSeconds:
            status.state === "indexing" && status.eta.kind === EMBEDDING_ETA.estimated
              ? status.eta.seconds
              : undefined
        },
        keptOff: undefined,
        totalPages: status.totalPages
      };
    case "failed": {
      if (
        status.previous.kind === EMBEDDING_MODEL_REF.none &&
        status.indexedPages >= status.totalPages
      )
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
        active: modelOf(status.previous),
        indexed: modelOf(status.previous),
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

export type SearchSource = "off" | "local" | "endpoint";

export function searchSourceOf(view: SearchView): SearchSource {
  const chosen = view.reindex?.to ?? view.active ?? view.unavailable;
  if (chosen === undefined) return "off";
  return chosen === SEARCH_ENDPOINT_MODEL_ID ? "endpoint" : "local";
}
