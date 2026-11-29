import { MODEL_ENDPOINT_INPUT } from "@arden-hq/protocol/model-endpoints"
import { Schema } from "effect"

const Sha256Schema = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u))
const PositiveIntSchema = Schema.Int.check(Schema.isGreaterThan(0))

const SAFE_RELATIVE_PATH = /^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/u
const PINNED_HUGGING_FACE_URL =
  /^https:\/\/huggingface\.co\/[^\s/]+\/[^\s/]+\/resolve\/[0-9a-f]{40}\/\S+$/u
const PINNED_HUGGING_FACE_PAGE =
  /^https:\/\/huggingface\.co\/[^\s/]+\/[^\s/]+\/blob\/[0-9a-f]{40}\/\S+$/u

export const MODEL_FILE_ROLE = {
  weights: "weights",
  projector: "projector",
  license: "license"
} as const

const ModelFileSchema = Schema.Struct({
  role: Schema.Literals(Object.values(MODEL_FILE_ROLE)),
  path: Schema.String.check(Schema.isPattern(SAFE_RELATIVE_PATH)),
  url: Schema.String.check(Schema.isPattern(PINNED_HUGGING_FACE_URL)),
  bytes: PositiveIntSchema,
  sha256: Sha256Schema
})

const EmbeddingManifestSchema = Schema.Struct({
  kind: Schema.Literal("embedding"),
  id: Schema.String.check(Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)),
  name: Schema.String.check(Schema.isMinLength(1)),
  license: Schema.Struct({
    name: Schema.String.check(Schema.isMinLength(1)),
    url: Schema.String.check(Schema.isPattern(PINNED_HUGGING_FACE_PAGE))
  }),
  source: Schema.Struct({
    repository: Schema.String.check(Schema.isMinLength(1)),
    revision: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u))
  }),
  input: Schema.Literals(["text", "text+image"]),
  contextTokens: PositiveIntSchema,
  files: Schema.Array(ModelFileSchema).check(Schema.isMinLength(1)),
  dimensions: PositiveIntSchema,
  pooling: Schema.Literals(["cls", "mean", "last"]),
  prefixes: Schema.Struct({ query: Schema.String, document: Schema.String })
})

const fileIssue = (manifest: (typeof EmbeddingManifestSchema)["Type"]): string | undefined => {
  const roles = manifest.files.map((file) => file.role)
  const paths = manifest.files.map((file) => file.path)
  const projectors = roles.filter((role) => role === MODEL_FILE_ROLE.projector).length
  if (roles.filter((role) => role === MODEL_FILE_ROLE.weights).length !== 1)
    return "needs exactly one weights file"
  if (roles.filter((role) => role === MODEL_FILE_ROLE.license).length > 1)
    return "at most one license file"
  if (new Set(paths).size !== paths.length) return "file paths must be distinct"
  if (manifest.input === MODEL_ENDPOINT_INPUT.textImage && projectors !== 1)
    return "text+image input needs exactly one projector file"
  if (manifest.input === MODEL_ENDPOINT_INPUT.text && projectors !== 0)
    return "a projector file needs text+image input"
  return undefined
}

const ModelManifestSchema = EmbeddingManifestSchema.check(
  Schema.makeFilter((manifest) => {
    const issue = fileIssue(manifest)
    return issue === undefined ? undefined : { path: ["files"], issue }
  })
)

export type ModelManifest = (typeof ModelManifestSchema)["Type"]

export const GRANITE_GGUF_ID = "granite-embedding-97m-multilingual-r2-q8"

const GRANITE_SOURCE_REPO = "ibm-granite/granite-embedding-97m-multilingual-r2"
const GRANITE_SOURCE_REV = "835ad14087e140460703cf0fae09f97d469d65c2"
const GRANITE_GGUF_REPO = "mykor/granite-embedding-97m-multilingual-r2-GGUF"
const GRANITE_GGUF_REV = "45ce642d3fab2033d167ec09641a159010f7d9d9"

export const LOCAL_MODEL_CATALOG: ReadonlyArray<ModelManifest> = Schema.decodeUnknownSync(
  Schema.Array(ModelManifestSchema)
)([
  {
    kind: "embedding",
    id: GRANITE_GGUF_ID,
    name: "Granite 97M",
    license: {
      name: "Apache-2.0",
      url: `https://huggingface.co/${GRANITE_SOURCE_REPO}/blob/${GRANITE_SOURCE_REV}/README.md`
    },
    source: { repository: GRANITE_SOURCE_REPO, revision: GRANITE_SOURCE_REV },
    input: "text",
    contextTokens: 2048,
    files: [
      {
        role: "weights",
        path: "granite-embedding-97M-multilingual-r2-Q8_0.gguf",
        url: `https://huggingface.co/${GRANITE_GGUF_REPO}/resolve/${GRANITE_GGUF_REV}/granite-embedding-97M-multilingual-r2-Q8_0.gguf`,
        bytes: 115_061_088,
        sha256: "25155b89638e501ac33495fa278d551d7545e1e2f62722a499bba1f064c080f2"
      }
    ],
    dimensions: 384,
    pooling: "cls",
    prefixes: { query: "", document: "" }
  }
])

export type EmbeddingManifest = Extract<ModelManifest, { kind: "embedding" }>

export const LOCAL_EMBEDDING_MODELS: ReadonlyArray<EmbeddingManifest> = LOCAL_MODEL_CATALOG.filter(
  (manifest): manifest is EmbeddingManifest => manifest.kind === "embedding"
)
