import path from "node:path"

import type { ModelManifest } from "./manifest.js"

export interface PresetModel {
  readonly manifest: ModelManifest
  readonly directory: string
}

const PARALLEL_SLOTS = 2
const EMBEDDING_BATCH_TOKENS = 2048

const fileOf = (model: PresetModel, role: "weights") => {
  const file = model.manifest.files.find((entry) => entry.role === role)
  return file === undefined ? undefined : path.join(model.directory, file.path)
}

const modelLines = (model: PresetModel): ReadonlyArray<string> => [
  `model = ${fileOf(model, "weights")}`,
  `parallel = ${PARALLEL_SLOTS}`,
  "load-on-startup = false",
  "embeddings = true",
  `pooling = ${model.manifest.pooling}`,
  `ctx-size = ${EMBEDDING_BATCH_TOKENS}`,
  `batch-size = ${EMBEDDING_BATCH_TOKENS}`,
  `ubatch-size = ${EMBEDDING_BATCH_TOKENS}`
]

const SKIP_SLOW_MEMORY_FIT_AT_CHILD_START = "fit = off"

export const renderModelsPreset = (models: ReadonlyArray<PresetModel>): string =>
  [
    "version = 1",
    "",
    "[*]",
    SKIP_SLOW_MEMORY_FIT_AT_CHILD_START,
    ...models.flatMap((model) => ["", `[${model.manifest.id}]`, ...modelLines(model)]),
    ""
  ].join("\n")
