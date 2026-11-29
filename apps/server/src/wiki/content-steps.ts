import type { ManagedFileRepositoryShape } from "@arden-hq/revisions/effect"
import { sha256Hex } from "@arden-hq/std/hash"
import { Effect } from "effect"

import { GLOBAL_WIKI_LOCATION_AUTHORITY } from "./authority.js"
import { isImportedPath } from "./collections.js"
import { createPage, updatePage, type WikiWrite } from "./commit-write-types.js"
import { mapRev, wikiError, type WikiError } from "./errors.js"
import type { WikiChanges } from "./page-change.js"
import { formatRedirectPage, namesTakenAt, normal, reviseWikiPage } from "./page.js"
import { activeRunPages } from "./snapshot.js"

interface ContentStepPage {
  readonly path: string
  readonly title: string
  readonly aliases: ReadonlyArray<string>
  readonly body: string
}
export interface ContentStepRedirect {
  readonly path: string
  readonly to: number
}
interface ContentStepRewrite {
  readonly pages: ReadonlyArray<ContentStepPage>
  readonly redirects: ReadonlyArray<ContentStepRedirect>
}
export interface WikiContentStep<E> {
  readonly name: string
  readonly reason: string
  readonly rewrite: (
    pages: ReadonlyArray<ContentStepPage>,
    taken: ReadonlySet<string>
  ) => Effect.Effect<ContentStepRewrite, E>
}

export const CONTENT_STEP_RESULT = {
  alreadyApplied: "already_applied",
  applied: "applied"
} as const
type WikiContentStepResult =
  | { readonly kind: typeof CONTENT_STEP_RESULT.alreadyApplied }
  | {
      readonly kind: typeof CONTENT_STEP_RESULT.applied
      readonly changedPaths: ReadonlyArray<string>
    }

export interface WikiContentStepMethods {
  readonly applyContentStep: <E>(
    step: WikiContentStep<E>
  ) => Effect.Effect<WikiContentStepResult, WikiError | E>
}

const ORIGIN_PREFIX = "memory.content-step."
export const isContentStepOrigin = (origin: string): boolean => origin.startsWith(ORIGIN_PREFIX)

export const makeWikiContentStepMethods = (
  repository: ManagedFileRepositoryShape,
  changes: WikiChanges
): WikiContentStepMethods => ({
  applyContentStep: Effect.fn("Wiki.applyContentStep")(function* <E>(
    step: WikiContentStep<E>
  ): Effect.fn.Return<WikiContentStepResult, WikiError | E> {
    const key = `memory-content-step:${step.name}`
    if ((yield* mapRev(repository.idempotencyReceipt(key), "read")) !== null)
      return { kind: "already_applied" }
    const { value: applied } = yield* changes.change(
      {
        operation: "update",
        actor: "system",
        origin: { kind: "system", name: `${ORIGIN_PREFIX}${step.name}` },
        authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
        reason: step.reason
      },
      Effect.fn("Wiki.planContentStep")(function* (snapshot) {
        const pages = activeRunPages(snapshot.pages).filter(
          ({ resource }) => !isImportedPath(resource.path)
        )
        const rewritten = yield* step.rewrite(
          pages.map(({ page, resource }) => ({
            path: resource.path,
            title: page.title,
            aliases: page.aliases,
            body: page.body
          })),
          namesTakenAt(snapshot.wholeSet.map((r) => r.resource.path))
        )
        const changed: Array<string> = []
        const writes: Array<WikiWrite> = []
        for (const [index, record] of pages.entries()) {
          const next = rewritten.pages[index]
          if (next === undefined) continue
          const content = yield* reviseWikiPage(record.page, {
            body: next.body,
            aliases: next.aliases
          }).pipe(
            Effect.mapError((cause) =>
              wikiError("update", "invalid", cause.message, { pageId: record.page.pageId, cause })
            )
          )
          if (content === record.page.content) continue
          changed.push(record.resource.path)
          writes.push(updatePage(record.resource, content))
        }
        const redirects = rewritten.redirects.flatMap(({ path, to }) =>
          pages[to] === undefined ? [] : [{ path, target: pages[to] }]
        )
        for (const { path, target } of redirects) {
          const pageId = `wiki-redirect:path:${sha256Hex(normal(path))}`
          writes.push(
            createPage(
              pageId,
              path,
              formatRedirectPage({
                pageId,
                title: target.page.title,
                redirectTo: target.page.pageId
              })
            )
          )
        }
        return {
          writes,
          value: { head: snapshot.head, changed: [...changed, ...redirects.map((r) => r.path)] }
        }
      })
    )
    if (applied.head !== null)
      yield* mapRev(repository.finalizeIdempotencyReceipt(key, key), "update")
    return { kind: "applied", changedPaths: applied.changed }
  })
})
