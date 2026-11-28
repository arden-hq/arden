import type { VisualizationManifest } from "@arden-hq/protocol/visualizations";
import { apiJson, fetchBinary } from "@/api/core";

export type { VisualizationManifest };

const basePath = (sessionId: string, ref: string): string =>
  `/sessions/${encodeURIComponent(sessionId)}/visualizations/${encodeURIComponent(ref)}`;

export const visualizationManifestApi = (
  sessionId: string,
  ref: string
): Promise<VisualizationManifest> => apiJson<VisualizationManifest>(basePath(sessionId, ref));

export const visualizationContentApi = (sessionId: string, ref: string): Promise<Blob> =>
  fetchBinary(`${basePath(sessionId, ref)}/content`);
