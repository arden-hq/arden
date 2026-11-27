import { Schema } from "effect"
import type { Mapped } from "../common/json.js"
import { NonNegativeIntSchema } from "../common/schema.js"

export const VISUALIZATION_RUNTIME_VERSION = 2 as const
export const VISUALIZATION_LIBRARIES = ["d3"] as const
export type VisualizationLibrary = (typeof VISUALIZATION_LIBRARIES)[number]
export const VISUALIZATION_KIND = { html: "html", image: "image", file: "file" } as const
export type VisualizationKind = (typeof VISUALIZATION_KIND)[keyof typeof VISUALIZATION_KIND]
export const ARTIFACT_ROLES = ["output", "working"] as const
export type ArtifactRole = (typeof ARTIFACT_ROLES)[number]
export const ARTIFACT_PRODUCER = { unrecorded: "unrecorded", run: "run", turn: "turn" } as const
export const ARTIFACT_OPERATION = { unkeyed: "unkeyed", keyed: "keyed" } as const

export const VisualizationRefSchema = Schema.String.check(
  Schema.isPattern(/^(?:viz|file)-[a-f0-9]{32}$/)
)
export const VisualizationKindSchema = Schema.Literals(Object.values(VISUALIZATION_KIND))
export const VisualizationModeSchema = Schema.Literals(["normal", "wide"] as const)
export type VisualizationMode = typeof VisualizationModeSchema.Type
export const ArtifactRoleSchema = Schema.Literals(ARTIFACT_ROLES)
export const VisualizationLibrariesSchema = Schema.Array(
  Schema.Literals(VISUALIZATION_LIBRARIES)
).check(Schema.isMaxLength(VISUALIZATION_LIBRARIES.length), Schema.isUnique())

const ArtifactOperationSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(ARTIFACT_OPERATION.unkeyed) }),
  Schema.Struct({ kind: Schema.Literal(ARTIFACT_OPERATION.keyed), key: Schema.String })
])
export type ArtifactOperation = typeof ArtifactOperationSchema.Type

const ManifestFacts = {
  runtime_version: Schema.Literal(VISUALIZATION_RUNTIME_VERSION),
  libraries: VisualizationLibrariesSchema,
  ref: VisualizationRefSchema,
  title: Schema.String,
  summary: Schema.String,
  mode: VisualizationModeSchema,
  media_type: Schema.String,
  byte_length: NonNegativeIntSchema,
  created_at: Schema.String,
  producer: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(ARTIFACT_PRODUCER.unrecorded) }),
    Schema.Struct({ kind: Schema.Literal(ARTIFACT_PRODUCER.run), run_id: Schema.String }),
    Schema.Struct({
      kind: Schema.Literal(ARTIFACT_PRODUCER.turn),
      run_id: Schema.String,
      turn_id: Schema.String
    })
  ]),
  operation: ArtifactOperationSchema,
  role: ArtifactRoleSchema
}

export const VisualizationManifestResponseSchema = Schema.Union([
  Schema.Struct({
    ...ManifestFacts,
    kind: Schema.Literals([VISUALIZATION_KIND.html, VISUALIZATION_KIND.image])
  }),
  Schema.Struct({
    ...ManifestFacts,
    kind: Schema.Literal(VISUALIZATION_KIND.file),
    filename: Schema.String
  })
])

export const VisualizationListResponseSchema = Schema.Array(VisualizationManifestResponseSchema)

const producerOf = (producer: (typeof VisualizationManifestResponseSchema.Type)["producer"]) => {
  if (producer.kind === ARTIFACT_PRODUCER.unrecorded) return producer
  if (producer.kind === ARTIFACT_PRODUCER.run)
    return { kind: producer.kind, runId: producer.run_id }
  return { kind: producer.kind, runId: producer.run_id, turnId: producer.turn_id }
}

const mapVisualizationManifest = (manifest: typeof VisualizationManifestResponseSchema.Type) => {
  const facts = {
    runtimeVersion: manifest.runtime_version,
    libraries: manifest.libraries,
    ref: manifest.ref,
    title: manifest.title,
    summary: manifest.summary,
    mode: manifest.mode,
    mediaType: manifest.media_type,
    byteLength: manifest.byte_length,
    createdAt: manifest.created_at,
    producer: producerOf(manifest.producer),
    operation: manifest.operation,
    role: manifest.role
  }
  return manifest.kind === VISUALIZATION_KIND.file
    ? { ...facts, kind: manifest.kind, filename: manifest.filename }
    : { ...facts, kind: manifest.kind }
}

export type ArtifactProducer = Mapped<typeof producerOf>
export type VisualizationManifest = Mapped<typeof mapVisualizationManifest>

export const toVisualizationManifest = (
  manifest: typeof VisualizationManifestResponseSchema.Type
): VisualizationManifest => mapVisualizationManifest(manifest)
