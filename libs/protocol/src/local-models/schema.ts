import type { MODEL_ENDPOINT_INPUT } from "../model-endpoints/schema.js"

export type LocalModelInput = (typeof MODEL_ENDPOINT_INPUT)[keyof typeof MODEL_ENDPOINT_INPUT]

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

export type LocalModelKind = (typeof LOCAL_MODEL_KIND)[keyof typeof LOCAL_MODEL_KIND]
export type LocalModelInstallReason =
  (typeof LOCAL_MODEL_INSTALL_REASON)[keyof typeof LOCAL_MODEL_INSTALL_REASON]

export type LocalModelInstall =
  | { readonly state: typeof LOCAL_MODEL_INSTALL_STATE.absent }
  | { readonly state: typeof LOCAL_MODEL_INSTALL_STATE.installed }
  | {
      readonly state:
        | typeof LOCAL_MODEL_INSTALL_STATE.downloading
        | typeof LOCAL_MODEL_INSTALL_STATE.stopped
      readonly received_bytes: number
      readonly total_bytes: number
    }
  | {
      readonly state: typeof LOCAL_MODEL_INSTALL_STATE.failed
      readonly reason: LocalModelInstallReason
      readonly received_bytes: number
      readonly total_bytes: number
    }
  | {
      readonly state: typeof LOCAL_MODEL_INSTALL_STATE.noSpace
      readonly needed_bytes: number
      readonly free_bytes: number
    }

export interface LocalModelInfo {
  readonly id: string
  readonly kind: LocalModelKind
  readonly name: string
  readonly license: string
  readonly license_url: string
  readonly input: LocalModelInput
  readonly total_bytes: number
  readonly install: LocalModelInstall
}

export type LocalModelRuntime =
  | { readonly state: "stopped" | "starting" | "running" }
  | { readonly state: "failed"; readonly error: string }

export type LocalModelsFreeSpace =
  | { readonly kind: typeof LOCAL_MODELS_FREE_SPACE.measured; readonly bytes: number }
  | { readonly kind: typeof LOCAL_MODELS_FREE_SPACE.unmeasured }

export interface LocalModelsStatus {
  readonly models: readonly LocalModelInfo[]
  readonly free_space: LocalModelsFreeSpace
  readonly runtime: LocalModelRuntime
}
