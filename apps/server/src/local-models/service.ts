import {
  LOCAL_MODEL_INSTALL_REASON,
  LOCAL_MODEL_INSTALL_STATE,
  LOCAL_MODEL_KIND,
  type LocalModelInfo,
  type LocalModelInstall,
  type LocalModelInstallReason,
  type LocalModelsStatus
} from "@arden-hq/protocol/local-models"
import { embeddingSearchUsesModel, isEmbeddingSearchStopped } from "@arden-hq/protocol/embeddings"
import { Context, Effect, FiberMap, Layer, Schema } from "effect"
import { mkdir, readFile, rm, stat, statfs, writeFile } from "node:fs/promises"
import path from "node:path"
import { WikiEmbeddingIndex } from "../embedding/wiki-index.js"
import { DOWNLOAD_REASON, DownloadError, downloadFile } from "../lib/download.js"
import { LOCAL_MODEL_CATALOG, type ModelManifest } from "./catalog.js"
import { LlamaServer, type PresetModel } from "./llama-server.js"

export class LocalModelNotFound extends Schema.TaggedError<LocalModelNotFound>()(
  "LocalModelNotFound",
  { id: Schema.String }
) {}

export class LocalModelInUse extends Schema.TaggedError<LocalModelInUse>()("LocalModelInUse", {
  id: Schema.String
}) {}

export class LocalModelsError extends Schema.TaggedError<LocalModelsError>()("LocalModelsError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect())
}) {}

export class LocalModels extends Context.Service<
  LocalModels,
  {
    readonly status: () => Effect.Effect<LocalModelsStatus>
    readonly install: (id: string) => Effect.Effect<LocalModelsStatus, LocalModelNotFound>
    readonly stop: (id: string) => Effect.Effect<LocalModelsStatus, LocalModelNotFound>
    readonly remove: (
      id: string
    ) => Effect.Effect<LocalModelsStatus, LocalModelNotFound | LocalModelInUse | LocalModelsError>
  }
>()("@arden-hq/server/local-models/LocalModels") {}

const DISK_HEADROOM_BYTES = 1024 * 1024 * 1024
const INSTALLED_MARKER = "installed.json"

type Live =
  | { readonly state: "downloading"; readonly received_bytes: number; readonly total_bytes: number }
  | Extract<LocalModelInstall, { state: "failed" | "no_space" }>

const totalBytesOf = (manifest: ModelManifest) =>
  manifest.files.reduce((sum, file) => sum + file.bytes, 0)

const ResumeSchema = Schema.fromJsonString(Schema.Struct({ resume: Schema.Array(Schema.String) }))
const InstalledMarkerSchema = Schema.fromJsonString(
  Schema.Struct({ id: Schema.String, files: Schema.Array(Schema.String) })
)

const sizeOf = async (file: string): Promise<number | undefined> => {
  const details = await stat(file).catch(() => undefined)
  return details?.isFile() === true ? details.size : undefined
}

const bytesOnDisk = Effect.fn("LocalModels.bytesOnDisk")(function* (
  manifest: ModelManifest,
  root: string
) {
  const directory = path.join(root, manifest.id)
  const sizes = yield* Effect.promise(() =>
    Promise.all(
      manifest.files.map(async (file) => {
        const destination = path.join(directory, file.path)
        const done = await sizeOf(destination)
        if (done === file.bytes) return done
        return Math.min((await sizeOf(`${destination}.partial`)) ?? 0, file.bytes)
      })
    )
  )
  return sizes.reduce((sum, size) => sum + size, 0)
})

const installedState = Effect.fn("LocalModels.installedState")(function* (
  manifest: ModelManifest,
  root: string
) {
  const directory = path.join(root, manifest.id)
  const marker = yield* Effect.promise(() =>
    readFile(path.join(directory, INSTALLED_MARKER), "utf8").catch(() => undefined)
  )
  const decoded =
    marker === undefined
      ? undefined
      : yield* Schema.decodeUnknownEffect(InstalledMarkerSchema)(marker).pipe(
          Effect.orElseSucceed(() => undefined)
        )
  const expected = manifest.files.map((file) => file.sha256)
  if (
    decoded?.id === manifest.id &&
    decoded.files.length === expected.length &&
    decoded.files.every((sha, index) => sha === expected[index])
  )
    return "installed" as const
  const exists = yield* Effect.promise(() =>
    stat(directory).then(
      () => true,
      () => false
    )
  )
  return exists ? ("partial" as const) : ("absent" as const)
})

const installModel = Effect.fn("LocalModels.installModel")(function* (
  manifest: ModelManifest,
  root: string,
  onProgress: (receivedBytes: number) => void
) {
  const directory = path.join(root, manifest.id)
  let finishedBytes = 0
  for (const file of manifest.files) {
    yield* downloadFile({
      file,
      destination: path.join(directory, file.path),
      fetch: globalThis.fetch,
      onBytes: (receivedBytes) => onProgress(finishedBytes + receivedBytes)
    })
    finishedBytes += file.bytes
  }
  yield* Effect.tryPromise({
    try: () =>
      writeFile(
        path.join(directory, INSTALLED_MARKER),
        JSON.stringify({ id: manifest.id, files: manifest.files.map((file) => file.sha256) })
      ),
    catch: (cause) =>
      new DownloadError({
        reason: "io",
        path: INSTALLED_MARKER,
        message: "Could not record the installed model",
        cause
      })
  })
})

const isNoSpace = (error: unknown): boolean => {
  let current: unknown = error
  for (let depth = 0; depth < 8 && typeof current === "object" && current !== null; depth += 1) {
    if ("code" in current && current.code === "ENOSPC") return true
    current = "cause" in current ? current.cause : undefined
  }
  return false
}

const failureReason = (reason: string): LocalModelInstallReason => {
  if (reason === DOWNLOAD_REASON.http || reason === DOWNLOAD_REASON.incomplete) return "network"
  if (reason === DOWNLOAD_REASON.hash || reason === DOWNLOAD_REASON.size) return "hash"
  return "disk"
}

const freeBytesAt = (directory: string) =>
  Effect.promise(() =>
    statfs(directory).then(
      (stats) => stats.bavail * stats.bsize,
      () => undefined
    )
  )

export const localModelsLayer = (options: {
  readonly root: string
}): Layer.Layer<LocalModels, never, LlamaServer | WikiEmbeddingIndex> =>
  Layer.effect(
    LocalModels,
    Effect.gen(function* () {
      const llama = yield* LlamaServer
      const embeddings = yield* WikiEmbeddingIndex
      const downloads = yield* FiberMap.make<string>()
      const live = new Map<string, Live>()
      const installed = new Set<string>()
      const resumeFile = path.join(options.root, "downloads.json")
      const byId = new Map(LOCAL_MODEL_CATALOG.map((manifest) => [manifest.id, manifest] as const))

      const find = (id: string): Effect.Effect<ModelManifest, LocalModelNotFound> => {
        const manifest = byId.get(id)
        return manifest === undefined
          ? Effect.fail(new LocalModelNotFound({ id }))
          : Effect.succeed(manifest)
      }

      const readResume = Effect.promise(() => readFile(resumeFile, "utf8").catch(() => "")).pipe(
        Effect.flatMap((text) => Schema.decodeUnknownEffect(ResumeSchema)(text)),
        Effect.map((value) => new Set(value.resume)),
        Effect.orElseSucceed(() => new Set<string>())
      )
      const writeResume = (change: (ids: Set<string>) => void) =>
        readResume.pipe(
          Effect.flatMap((ids) => {
            change(ids)
            return Effect.promise(() =>
              mkdir(options.root, { recursive: true })
                .then(() => writeFile(resumeFile, JSON.stringify({ resume: [...ids] })))
                .catch(() => undefined)
            )
          })
        )

      const refreshInstalled = (manifest: ModelManifest) =>
        installedState(manifest, options.root).pipe(
          Effect.tap((state) =>
            Effect.sync(() => {
              if (state === LOCAL_MODEL_INSTALL_STATE.installed) installed.add(manifest.id)
              else installed.delete(manifest.id)
            })
          )
        )
      yield* Effect.forEach(LOCAL_MODEL_CATALOG, refreshInstalled, { discard: true })

      const installOf = Effect.fn("LocalModels.installOf")(function* (manifest: ModelManifest) {
        const current = live.get(manifest.id)
        if (current !== undefined) return current
        if (installed.has(manifest.id)) return { state: "installed" } as const
        const received = yield* bytesOnDisk(manifest, options.root)
        return received === 0
          ? ({ state: "absent" } as const)
          : ({
              state: "stopped",
              received_bytes: received,
              total_bytes: totalBytesOf(manifest)
            } as const)
      })

      const status = Effect.fn("LocalModels.status")(function* () {
        const models = yield* Effect.forEach(
          LOCAL_MODEL_CATALOG,
          (manifest): Effect.Effect<LocalModelInfo> =>
            installOf(manifest).pipe(
              Effect.map((install) => ({
                id: manifest.id,
                kind: manifest.kind,
                name: manifest.name,
                license: manifest.license.name,
                license_url: manifest.license.url,
                input: manifest.input,
                total_bytes: totalBytesOf(manifest),
                install
              }))
            )
        )
        yield* Effect.promise(() => mkdir(options.root, { recursive: true }).catch(() => undefined))
        const free = yield* freeBytesAt(options.root)
        return {
          models,
          free_space:
            free === undefined
              ? { kind: "unmeasured" as const }
              : { kind: "measured" as const, bytes: free },
          runtime: yield* llama.runtime()
        }
      })

      const adoptForSearch = (manifest: ModelManifest) =>
        manifest.kind !== LOCAL_MODEL_KIND.embedding
          ? Effect.void
          : embeddings.status().pipe(
              Effect.flatMap((search) =>
                isEmbeddingSearchStopped(search)
                  ? embeddings.control({ kind: "choose", modelId: manifest.id })
                  : Effect.void
              ),
              Effect.catchCause((cause) =>
                Effect.logWarning("Could not switch search to the downloaded model", cause)
              )
            )

      const markInstalled = Effect.fn("LocalModels.installed")(function* (manifest: ModelManifest) {
        live.delete(manifest.id)
        yield* refreshInstalled(manifest)
        yield* writeResume((ids) => ids.delete(manifest.id))
        yield* llama.restart()
        yield* adoptForSearch(manifest)
      })

      const failed = Effect.fn("LocalModels.failed")(function* (
        manifest: ModelManifest,
        error: { readonly reason: string }
      ) {
        const totalBytes = totalBytesOf(manifest)
        const receivedBytes = yield* bytesOnDisk(manifest, options.root)
        const noSpace = isNoSpace(error)
        if (noSpace) {
          live.set(manifest.id, {
            state: "no_space",
            needed_bytes: totalBytes - receivedBytes + DISK_HEADROOM_BYTES,
            free_bytes: (yield* freeBytesAt(options.root)) ?? 0
          })
        } else {
          live.set(manifest.id, {
            state: "failed",
            reason: failureReason(error.reason),
            received_bytes: receivedBytes,
            total_bytes: totalBytes
          })
        }
        if (noSpace || failureReason(error.reason) !== LOCAL_MODEL_INSTALL_REASON.network)
          yield* writeResume((ids) => ids.delete(manifest.id))
        yield* Effect.logWarning("A local model download failed", { id: manifest.id, error })
      })

      const download = Effect.fn("LocalModels.download")(function* (manifest: ModelManifest) {
        const totalBytes = totalBytesOf(manifest)
        live.set(manifest.id, {
          state: "downloading",
          received_bytes: yield* bytesOnDisk(manifest, options.root),
          total_bytes: totalBytes
        })
        yield* installModel(manifest, options.root, (receivedBytes) =>
          live.set(manifest.id, {
            state: "downloading",
            received_bytes: receivedBytes,
            total_bytes: totalBytes
          })
        ).pipe(
          Effect.matchEffect({
            onSuccess: () => markInstalled(manifest),
            onFailure: (error) => failed(manifest, error)
          }),
          Effect.onInterrupt(() => Effect.sync(() => live.delete(manifest.id)))
        )
      })

      const start = Effect.fn("LocalModels.start")(function* (manifest: ModelManifest) {
        if (installed.has(manifest.id) || (yield* FiberMap.has(downloads, manifest.id))) return
        const neededBytes = totalBytesOf(manifest) - (yield* bytesOnDisk(manifest, options.root))
        yield* Effect.promise(() => mkdir(options.root, { recursive: true }).catch(() => undefined))
        const free = yield* freeBytesAt(options.root)
        if (free !== undefined && free < neededBytes + DISK_HEADROOM_BYTES) {
          live.set(manifest.id, {
            state: "no_space",
            needed_bytes: neededBytes + DISK_HEADROOM_BYTES,
            free_bytes: free
          })
          return
        }
        yield* writeResume((ids) => ids.add(manifest.id))
        live.set(manifest.id, {
          state: "downloading",
          received_bytes: totalBytesOf(manifest) - neededBytes,
          total_bytes: totalBytesOf(manifest)
        })
        yield* FiberMap.run(downloads, manifest.id, { onlyIfMissing: true })(download(manifest))
      })

      yield* Effect.forkScoped(
        Effect.sleep("10 seconds").pipe(
          Effect.andThen(readResume),
          Effect.flatMap((ids) =>
            Effect.forEach(
              [...ids].flatMap((id) => {
                const manifest = byId.get(id)
                return manifest === undefined ? [] : [manifest]
              }),
              start,
              { discard: true }
            )
          )
        )
      )

      const remove = Effect.fn("LocalModels.remove")(function* (id: string) {
        yield* find(id)
        const search = yield* embeddings.status().pipe(Effect.orElseSucceed(() => undefined))
        if (search !== undefined && embeddingSearchUsesModel(search, id))
          return yield* new LocalModelInUse({ id })
        yield* FiberMap.remove(downloads, id)
        yield* writeResume((ids) => ids.delete(id))
        live.delete(id)
        const wasInstalled = installed.delete(id)
        yield* Effect.tryPromise({
          try: () => rm(path.join(options.root, id), { recursive: true, force: true }),
          catch: (cause) =>
            new LocalModelsError({ message: "Could not delete the model files", cause })
        })
        if (wasInstalled) yield* llama.restart()
        return yield* status()
      })

      return LocalModels.of({
        status,
        install: (id) =>
          find(id).pipe(
            Effect.tap((manifest) =>
              FiberMap.has(downloads, manifest.id).pipe(
                Effect.tap((running) => Effect.sync(() => running || live.delete(manifest.id)))
              )
            ),
            Effect.flatMap(start),
            Effect.andThen(status())
          ),
        stop: (id) =>
          find(id).pipe(
            Effect.tap((manifest) =>
              FiberMap.remove(downloads, manifest.id).pipe(
                Effect.andThen(writeResume((ids) => ids.delete(manifest.id))),
                Effect.andThen(Effect.sync(() => live.delete(manifest.id)))
              )
            ),
            Effect.andThen(status())
          ),
        remove
      })
    })
  )

export const installedPresetModels = (root: string): Effect.Effect<ReadonlyArray<PresetModel>> =>
  Effect.filter(LOCAL_MODEL_CATALOG, (manifest) => isInstalled(root, manifest)).pipe(
    Effect.map((manifests) =>
      manifests.map((manifest) => ({ manifest, directory: path.join(root, manifest.id) }))
    )
  )

export const isInstalled = (root: string, manifest: ModelManifest): Effect.Effect<boolean> =>
  installedState(manifest, root).pipe(
    Effect.map((state) => state === LOCAL_MODEL_INSTALL_STATE.installed)
  )
