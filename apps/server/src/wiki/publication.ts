import type { ManagedFileRepositoryShape } from "@arden-hq/revisions/effect"
import { Context, Effect, Schema } from "effect"

import type { SpaceStore } from "../persistence/spaces/store.js"
import { mapRev, wikiError, type WikiError } from "./errors.js"
import { WIKI_ORIGIN_KIND, decodeWikiOrigin, type WikiCommitOrigin } from "./origin.js"
import { isSpacePage } from "./space-index.js"

export class WikiChangeSinkError extends Schema.TaggedError<WikiChangeSinkError>()(
  "WikiChangeSinkError",
  { cause: Schema.Defect() }
) {}

export interface WikiChange {
  readonly previousRevision: string | null
  readonly revision: string
  readonly savedAt: string
  readonly paths: ReadonlyArray<string>
  readonly origin: WikiCommitOrigin
  readonly hasSpacePage: boolean
}

export class WikiChangeSink extends Context.Service<
  WikiChangeSink,
  {
    readonly cursor: (
      initialRevision: string | null
    ) => Effect.Effect<string | null, WikiChangeSinkError>
    readonly publish: (
      change: WikiChange
    ) => Effect.Effect<{ readonly queued: number } | null, WikiChangeSinkError>
  }
>()("@arden-hq/server/wiki/WikiChangeSink") {}

const storageError = (cause: unknown) =>
  wikiError("list", "storage", "Memory change publication remains pending", { cause })

export const makeWikiPublisher = Effect.fn("Wiki.makePublisher")(function* (
  repository: ManagedFileRepositoryShape,
  sink: WikiChangeSink["Service"],
  spaces: SpaceStore["Service"]
) {
  const openingHead = yield* mapRev(repository.currentRevision, "open")
  yield* sink.cursor(openingHead).pipe(Effect.mapError(storageError))
  return Effect.fn("Wiki.publishChanges")(function* (): Effect.fn.Return<
    { readonly queued: number },
    WikiError
  > {
    const cursor = yield* sink.cursor(openingHead).pipe(Effect.mapError(storageError))
    const head = yield* mapRev(repository.currentRevision, "list")
    if (head === cursor) return { queued: 0 }
    const commits = yield* mapRev(repository.history({ start: head, stopBefore: cursor }), "list")
    const oldest = commits.at(-1)
    if (oldest === undefined || oldest.parentId !== cursor)
      return yield* wikiError(
        "list",
        "corrupt",
        "Memory publication cursor is outside the current history"
      )
    let queued = 0
    for (const commit of commits.slice(-32).reverse()) {
      const resources = commit.changes.flatMap((c) => [
        ...(c.before === null ? [] : [c.before]),
        ...(c.after === null ? [] : [c.after])
      ])
      const origin = decodeWikiOrigin(commit.origin)
      let hasSpacePage = origin.kind === WIKI_ORIGIN_KIND.space_page
      for (const r of resources) {
        if (hasSpacePage) break
        hasSpacePage = yield* isSpacePage(spaces, r.resourceId, r.path).pipe(
          Effect.mapError(storageError)
        )
      }
      const result = yield* sink
        .publish({
          previousRevision: commit.parentId,
          revision: commit.commitId,
          savedAt: commit.timestamp,
          paths: [...new Set(resources.map((r) => r.path))].sort(),
          origin,
          hasSpacePage
        })
        .pipe(Effect.mapError(storageError))
      if (result === null) break
      queued += result.queued
    }
    return { queued }
  })
})
