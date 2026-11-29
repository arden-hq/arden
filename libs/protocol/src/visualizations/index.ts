import { decoderFor } from "../common/boundary.js"
import { VisualizationManifestResponseSchema } from "./schema.js"

export {
  ARTIFACT_OPERATION,
  ARTIFACT_PRODUCER,
  ARTIFACT_ROLES,
  VISUALIZATION_KIND,
  VISUALIZATION_LIBRARIES,
  VISUALIZATION_RUNTIME_VERSION,
  type ArtifactRole,
  type VisualizationLibrary,
  type VisualizationManifest
} from "./schema.js"

export const visualizationDecoders = {
  manifest: decoderFor(VisualizationManifestResponseSchema, "Invalid visualization manifest")
} as const
