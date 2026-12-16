import type { LocalModelsStatus } from "@arden-hq/protocol/local-models"
import { Context, Effect, Layer } from "effect"
import { mkdir, rm, rmdir, statfs } from "node:fs/promises"
import path from "node:path"

export class LocalModels extends Context.Service<
  LocalModels,
  {
    readonly status: () => Effect.Effect<LocalModelsStatus>
  }
>()("@arden-hq/server/local-models/LocalModels") {}

const RETIRED_LOCAL_MODEL_DIRS = [
  "granite-embedding-97m-multilingual-r2-q8",
  "ibm-granite/granite-embedding-97m-multilingual-r2"
] as const
const RETIRED_EMPTY_PARENT_DIRS = ["ibm-granite"] as const

const freeBytesAt = (directory: string) =>
  Effect.promise(() =>
    statfs(directory).then(
      (stats) => stats.bavail * stats.bsize,
      () => undefined
    )
  )

export const localModelsLayer = (options: { readonly root: string }): Layer.Layer<LocalModels> =>
  Layer.effect(
    LocalModels,
    Effect.gen(function* () {
      yield* Effect.forEach(
        RETIRED_LOCAL_MODEL_DIRS,
        (dir) =>
          Effect.promise(() =>
            rm(path.join(options.root, dir), { recursive: true, force: true }).catch(
              () => undefined
            )
          ),
        { discard: true }
      )
      yield* Effect.forEach(
        RETIRED_EMPTY_PARENT_DIRS,
        (dir) => Effect.promise(() => rmdir(path.join(options.root, dir)).catch(() => undefined)),
        { discard: true }
      )

      const status = Effect.fn("LocalModels.status")(function* () {
        yield* Effect.promise(() => mkdir(options.root, { recursive: true }).catch(() => undefined))
        const free = yield* freeBytesAt(options.root)
        return {
          models: [],
          free_space:
            free === undefined
              ? { kind: "unmeasured" as const }
              : { kind: "measured" as const, bytes: free },
          runtime: { state: "stopped" as const }
        }
      })

      return LocalModels.of({ status })
    })
  )
