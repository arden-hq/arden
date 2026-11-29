import { decoderFor } from "../common/boundary.js"
import { LocalModelsStatusSchema } from "./schema.js"

export {
  LOCAL_MODEL_INSTALL_REASON,
  LOCAL_MODEL_INSTALL_STATE,
  LOCAL_MODEL_KIND,
  LOCAL_MODELS_FREE_SPACE,
  type LocalModelInfo,
  type LocalModelInstall,
  type LocalModelInstallReason,
  type LocalModelRuntime,
  type LocalModelsStatus
} from "./schema.js"

export const localModelsDecoders = {
  status: decoderFor(LocalModelsStatusSchema, "Invalid local models status")
} as const

export const localModelsRoutes = {
  status: "/local-models",
  install: (id: string): string => `/local-models/${encodeURIComponent(id)}/install`,
  stop: (id: string): string => `/local-models/${encodeURIComponent(id)}/stop`,
  remove: (id: string): string => `/local-models/${encodeURIComponent(id)}`
} as const
