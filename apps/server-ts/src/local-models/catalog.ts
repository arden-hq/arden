import { LOCAL_MODEL_KIND } from "@arden-hq/protocol/local-models"
import { Schema } from "effect"

import { type ModelManifest, ModelManifestSchema } from "./manifest.js"

const huggingFace = (repository: string, revision: string, file: string) =>
  `https://huggingface.co/${repository}/resolve/${revision}/${file}`
const huggingFacePage = (repository: string, revision: string, file: string) =>
  `https://huggingface.co/${repository}/blob/${revision}/${file}`

export const GRANITE_GGUF_ID = "granite-embedding-97m-multilingual-r2-q8"

const GRANITE_SOURCE_REPOSITORY = "ibm-granite/granite-embedding-97m-multilingual-r2"
const GRANITE_SOURCE_REVISION = "835ad14087e140460703cf0fae09f97d469d65c2"
const GRANITE_GGUF_REPOSITORY = "mykor/granite-embedding-97m-multilingual-r2-GGUF"
const GRANITE_GGUF_REVISION = "45ce642d3fab2033d167ec09641a159010f7d9d9"

const entries = [
  {
    kind: "embedding",
    id: GRANITE_GGUF_ID,
    name: "Granite 97M",
    license: {
      name: "Apache-2.0",
      url: huggingFacePage(GRANITE_SOURCE_REPOSITORY, GRANITE_SOURCE_REVISION, "README.md")
    },
    source: { repository: GRANITE_SOURCE_REPOSITORY, revision: GRANITE_SOURCE_REVISION },
    input: "text",
    contextTokens: 2048,
    files: [
      {
        role: "weights",
        path: "granite-embedding-97M-multilingual-r2-Q8_0.gguf",
        url: huggingFace(
          GRANITE_GGUF_REPOSITORY,
          GRANITE_GGUF_REVISION,
          "granite-embedding-97M-multilingual-r2-Q8_0.gguf"
        ),
        bytes: 115_061_088,
        sha256: "25155b89638e501ac33495fa278d551d7545e1e2f62722a499bba1f064c080f2"
      }
    ],
    dimensions: 384,
    pooling: "cls",
    prefixes: { query: "", document: "" }
  }
]

export const LOCAL_MODEL_CATALOG: ReadonlyArray<ModelManifest> = Schema.decodeUnknownSync(
  Schema.Array(ModelManifestSchema)
)(entries)

export type EmbeddingManifest = Extract<ModelManifest, { kind: "embedding" }>

export const LOCAL_EMBEDDING_MODELS = LOCAL_MODEL_CATALOG.filter(
  (manifest): manifest is EmbeddingManifest => manifest.kind === LOCAL_MODEL_KIND.embedding
)
