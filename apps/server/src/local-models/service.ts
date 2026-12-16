import { Effect, Layer } from "effect"
import { rm, rmdir } from "node:fs/promises"
import path from "node:path"

const RETIRED_LOCAL_MODEL_DIRS = [
  "granite-embedding-97m-multilingual-r2-q8",
  "ibm-granite/granite-embedding-97m-multilingual-r2"
] as const
const RETIRED_EMPTY_PARENT_DIRS = ["ibm-granite"] as const

export const cleanupRetiredLocalModelsLayer = (options: {
  readonly root: string
}): Layer.Layer<never> =>
  Layer.effectDiscard(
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
    })
  )
