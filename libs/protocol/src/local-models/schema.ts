import { Schema } from "effect"
import type { Mapped } from "../common/json.js"
import { NonNegativeIntSchema, withExtras } from "../common/schema.js"
import { MODEL_ENDPOINT_INPUT } from "../model-endpoints/schema.js"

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
  hash: "hash",
  disk: "disk"
} as const
export const LOCAL_MODEL_KIND = { embedding: "embedding" } as const
export const LOCAL_MODELS_FREE_SPACE = { measured: "measured", unmeasured: "unmeasured" } as const

export type LocalModelInstallReason =
  (typeof LOCAL_MODEL_INSTALL_REASON)[keyof typeof LOCAL_MODEL_INSTALL_REASON]
export type LocalModelKind = (typeof LOCAL_MODEL_KIND)[keyof typeof LOCAL_MODEL_KIND]

const ModelIdSchema = Schema.String.check(Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u))
const bytes = { received_bytes: NonNegativeIntSchema, total_bytes: NonNegativeIntSchema }

const InstallWireSchema = Schema.Union([
  withExtras({ state: Schema.Literal(LOCAL_MODEL_INSTALL_STATE.absent) }),
  withExtras({
    state: Schema.Literals([
      LOCAL_MODEL_INSTALL_STATE.downloading,
      LOCAL_MODEL_INSTALL_STATE.stopped
    ]),
    ...bytes
  }),
  withExtras({
    state: Schema.Literal(LOCAL_MODEL_INSTALL_STATE.failed),
    reason: Schema.Literals(Object.values(LOCAL_MODEL_INSTALL_REASON)),
    ...bytes
  }),
  withExtras({
    state: Schema.Literal(LOCAL_MODEL_INSTALL_STATE.noSpace),
    needed_bytes: NonNegativeIntSchema,
    free_bytes: NonNegativeIntSchema
  }),
  withExtras({ state: Schema.Literal(LOCAL_MODEL_INSTALL_STATE.installed) })
])

const ModelWireSchema = withExtras({
  id: ModelIdSchema,
  kind: Schema.Literals(Object.values(LOCAL_MODEL_KIND)),
  name: Schema.NonEmptyString,
  license: Schema.NonEmptyString,
  license_url: Schema.NonEmptyString,
  input: Schema.Literals(Object.values(MODEL_ENDPOINT_INPUT)),
  total_bytes: NonNegativeIntSchema,
  install: InstallWireSchema
})

const RuntimeWireSchema = Schema.Union([
  withExtras({ state: Schema.Literals(["stopped", "starting", "running"] as const) }),
  withExtras({ state: Schema.Literal("failed"), error: Schema.NonEmptyString })
])

const FreeSpaceSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(LOCAL_MODELS_FREE_SPACE.measured),
    bytes: NonNegativeIntSchema
  }),
  Schema.Struct({ kind: Schema.Literal(LOCAL_MODELS_FREE_SPACE.unmeasured) })
])

export const LocalModelsStatusResponseSchema = withExtras({
  models: Schema.Array(ModelWireSchema),
  free_space: FreeSpaceSchema,
  runtime: RuntimeWireSchema
})

export type LocalModelsFreeSpace = typeof FreeSpaceSchema.Type
type InstallWire = typeof InstallWireSchema.Type
type ModelWire = typeof ModelWireSchema.Type
type StatusWire = typeof LocalModelsStatusResponseSchema.Type

const installFromWire = (install: InstallWire) => {
  switch (install.state) {
    case LOCAL_MODEL_INSTALL_STATE.absent:
    case LOCAL_MODEL_INSTALL_STATE.installed:
      return { state: install.state }
    case LOCAL_MODEL_INSTALL_STATE.downloading:
    case LOCAL_MODEL_INSTALL_STATE.stopped:
      return {
        state: install.state,
        receivedBytes: install.received_bytes,
        totalBytes: install.total_bytes
      }
    case LOCAL_MODEL_INSTALL_STATE.failed:
      return {
        state: LOCAL_MODEL_INSTALL_STATE.failed,
        reason: install.reason,
        receivedBytes: install.received_bytes,
        totalBytes: install.total_bytes
      }
    case LOCAL_MODEL_INSTALL_STATE.noSpace:
      return {
        state: LOCAL_MODEL_INSTALL_STATE.noSpace,
        neededBytes: install.needed_bytes,
        freeBytes: install.free_bytes
      }
  }
}

const modelFromWire = (model: ModelWire) => ({
  id: model.id,
  kind: model.kind,
  name: model.name,
  license: model.license,
  licenseUrl: model.license_url,
  input: model.input,
  totalBytes: model.total_bytes,
  install: installFromWire(model.install)
})

const mapLocalModelsStatusValue = (status: StatusWire) => ({
  models: status.models.map(modelFromWire),
  freeSpace: status.free_space,
  runtime:
    status.runtime.state === "failed"
      ? { state: "failed" as const, error: status.runtime.error }
      : { state: status.runtime.state }
})

export type LocalModelInstall = Mapped<typeof installFromWire>
export type LocalModelInfo = Mapped<typeof modelFromWire>
export type LocalModelsStatus = Mapped<typeof mapLocalModelsStatusValue>
export type LocalModelRuntime = LocalModelsStatus["runtime"]

export const mapLocalModelsStatus = (status: StatusWire): LocalModelsStatus =>
  mapLocalModelsStatusValue(status)

const installToWire = (install: LocalModelInstall): InstallWire => {
  switch (install.state) {
    case LOCAL_MODEL_INSTALL_STATE.absent:
    case LOCAL_MODEL_INSTALL_STATE.installed:
      return { state: install.state }
    case LOCAL_MODEL_INSTALL_STATE.downloading:
    case LOCAL_MODEL_INSTALL_STATE.stopped:
      return {
        state: install.state,
        received_bytes: install.receivedBytes,
        total_bytes: install.totalBytes
      }
    case LOCAL_MODEL_INSTALL_STATE.failed:
      return {
        state: LOCAL_MODEL_INSTALL_STATE.failed,
        reason: install.reason,
        received_bytes: install.receivedBytes,
        total_bytes: install.totalBytes
      }
    case LOCAL_MODEL_INSTALL_STATE.noSpace:
      return {
        state: LOCAL_MODEL_INSTALL_STATE.noSpace,
        needed_bytes: install.neededBytes,
        free_bytes: install.freeBytes
      }
  }
}

export const localModelsStatusResponse = (status: LocalModelsStatus): StatusWire => ({
  models: status.models.map((model) => ({
    id: model.id,
    kind: model.kind,
    name: model.name,
    license: model.license,
    license_url: model.licenseUrl,
    input: model.input,
    total_bytes: model.totalBytes,
    install: installToWire(model.install)
  })),
  free_space: status.freeSpace,
  runtime:
    status.runtime.state === "failed"
      ? { state: "failed", error: status.runtime.error }
      : { state: status.runtime.state }
})
