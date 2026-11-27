import { projectedDecoderFor } from "../common/boundary.js"
import {
  VisualizationListResponseSchema,
  VisualizationManifestResponseSchema,
  toVisualizationManifest
} from "./schema.js"

export {
  ARTIFACT_OPERATION,
  ARTIFACT_PRODUCER,
  ARTIFACT_ROLES,
  VISUALIZATION_KIND,
  VISUALIZATION_LIBRARIES,
  VISUALIZATION_RUNTIME_VERSION,
  type ArtifactOperation,
  type ArtifactProducer,
  type ArtifactRole,
  type VisualizationKind,
  type VisualizationLibrary,
  type VisualizationManifest,
  type VisualizationMode
} from "./schema.js"

export const visualizationDecoders = {
  manifest: projectedDecoderFor(
    VisualizationManifestResponseSchema,
    toVisualizationManifest,
    "Invalid visualization manifest"
  ),
  list: projectedDecoderFor(
    VisualizationListResponseSchema,
    (manifests) => manifests.map(toVisualizationManifest),
    "Invalid visualization list"
  )
} as const
