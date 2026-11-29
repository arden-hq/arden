import { Schema } from "effect"
import { MODEL_ENDPOINT_INPUT } from "../model-endpoints/schema.js"

const LocalModelInputSchema = Schema.Literals(Object.values(MODEL_ENDPOINT_INPUT))

export type LocalModelInput = typeof LocalModelInputSchema.Type

export const LOCAL_MODEL_KIND = { embedding: "embedding" } as const
export const LOCAL_MODEL_INSTALL_STATE = {
  absent: "absent",
  downloading: "downloading",
  stopped: "stopped",
  failed: "failed",
  noSpace: "no_space",
  installed: "installed"
} as const
export const LOCAL_MODEL_INSTALL_REASON = {
  network: "network",
  disk: "disk",
  hash: "hash",
  error: "error"
} as const
export const LOCAL_MODELS_FREE_SPACE = {
  measured: "measured",
  unmeasured: "unmeasured"
} as const

const LocalModelInstallReasonSchema = Schema.Literals(Object.values(LOCAL_MODEL_INSTALL_REASON))

const LocalModelInstallSchema = Schema.Union([
  Schema.Struct({ state: Schema.Literal(LOCAL_MODEL_INSTALL_STATE.absent) }),
  Schema.Struct({ state: Schema.Literal(LOCAL_MODEL_INSTALL_STATE.installed) }),
  Schema.Struct({
    state: Schema.Literals([
      LOCAL_MODEL_INSTALL_STATE.downloading,
      LOCAL_MODEL_INSTALL_STATE.stopped
    ]),
    received_bytes: Schema.Number,
    total_bytes: Schema.Number
  }),
  Schema.Struct({
    state: Schema.Literal(LOCAL_MODEL_INSTALL_STATE.failed),
    reason: LocalModelInstallReasonSchema,
    received_bytes: Schema.Number,
    total_bytes: Schema.Number
  }),
  Schema.Struct({
    state: Schema.Literal(LOCAL_MODEL_INSTALL_STATE.noSpace),
    needed_bytes: Schema.Number,
    free_bytes: Schema.Number
  })
])

const LocalModelInfoSchema = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(Object.values(LOCAL_MODEL_KIND)),
  name: Schema.String,
  license: Schema.String,
  license_url: Schema.String,
  input: LocalModelInputSchema,
  total_bytes: Schema.Number,
  install: LocalModelInstallSchema
})

const LocalModelRuntimeSchema = Schema.Union([
  Schema.Struct({ state: Schema.Literals(["stopped", "starting", "running"]) }),
  Schema.Struct({ state: Schema.Literal("failed"), error: Schema.String })
])

const LocalModelsFreeSpaceSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(LOCAL_MODELS_FREE_SPACE.measured), bytes: Schema.Number }),
  Schema.Struct({ kind: Schema.Literal(LOCAL_MODELS_FREE_SPACE.unmeasured) })
])

export const LocalModelsStatusSchema = Schema.Struct({
  models: Schema.Array(LocalModelInfoSchema),
  free_space: LocalModelsFreeSpaceSchema,
  runtime: LocalModelRuntimeSchema
})

export type LocalModelKind = (typeof LOCAL_MODEL_KIND)[keyof typeof LOCAL_MODEL_KIND]
export type LocalModelInstallReason = typeof LocalModelInstallReasonSchema.Type
export type LocalModelInstall = typeof LocalModelInstallSchema.Type
export type LocalModelInfo = typeof LocalModelInfoSchema.Type
export type LocalModelRuntime = typeof LocalModelRuntimeSchema.Type
export type LocalModelsFreeSpace = typeof LocalModelsFreeSpaceSchema.Type
export type LocalModelsStatus = typeof LocalModelsStatusSchema.Type
