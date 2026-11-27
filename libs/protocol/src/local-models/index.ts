import { projectedDecoderFor } from "../common/boundary.js"
import { LocalModelsStatusResponseSchema, mapLocalModelsStatus } from "./schema.js"

export {
  LOCAL_MODEL_INSTALL_REASON,
  LOCAL_MODEL_INSTALL_STATE,
  LOCAL_MODEL_KIND,
  LOCAL_MODELS_FREE_SPACE,
  type LocalModelInfo,
  type LocalModelInstall,
  type LocalModelInstallReason,
  type LocalModelKind,
  type LocalModelRuntime,
  type LocalModelsFreeSpace,
  type LocalModelsStatus
} from "./schema.js"

export const localModelsDecoders = {
  status: projectedDecoderFor(
    LocalModelsStatusResponseSchema,
    mapLocalModelsStatus,
    "Invalid local models status"
  )
} as const

export const localModelsRoutes = {
  status: "/local-models",
  install: (id: string) => `/local-models/${encodeURIComponent(id)}/install`,
  stop: (id: string) => `/local-models/${encodeURIComponent(id)}/stop`,
  remove: (id: string) => `/local-models/${encodeURIComponent(id)}`
} as const
