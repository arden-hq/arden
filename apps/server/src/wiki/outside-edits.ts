import {
  UNTRACKED_FILE_KIND,
  WORKING_FILE_CHANGE_KIND,
  WorkingFileChangedError,
  type AdoptableWorkingChange,
  type ManagedFileRepositoryShape,
  type UntrackedFile,
  type WorkingFileChange
} from "@arden-hq/revisions/effect"
import { sha256Hex } from "@arden-hq/std/hash"
import { compareCodePoints } from "@arden-hq/std/json"
import { Effect, Option, Result } from "effect"

import type { SpaceStore } from "../persistence/spaces/store.js"
import { GLOBAL_WIKI_LOCATION_AUTHORITY } from "./authority.js"
import { codeOwnedPage } from "./code-owned-pages.js"
import { commitOutsideChange } from "./commit.js"
import type { WikiCommitError, WikiWriter } from "./commit-write-types.js"
import { WIKI_ERROR_REASON, WikiError, mapRev, mapRevisionError } from "./errors.js"
import type { WikiCommitIdentity } from "./origin.js"
import { decodeUtf8, isReadme, parseWikiPage, replacementContent } from "./page.js"
import type { Snapshot } from "./snapshot.js"
import { UNTRACKED_PAGES, untrackedFiles } from "./untracked.js"

type SetAsideReason = "unreadable" | "refused" | "moved" | "many_missing"
interface SetAside {
  readonly kind: "set_aside"
  readonly pageId: string
  readonly path: string
  readonly reason: SetAsideReason
  readonly detail: string
}
type OutsideEdit = { readonly kind: "take_in"; readonly change: AdoptableWorkingChange } | SetAside

export type OutsideEditState =
  | { readonly kind: "set_aside"; readonly path: string; readonly detail: string }
  | { readonly kind: "settling"; readonly path: string }

export interface OutsideEditCheck {
  readonly notInMemory: ReadonlyArray<string>
  readonly otherFiles: ReadonlyArray<string>
  readonly unreadableFiles: ReadonlyArray<{ readonly path: string; readonly reason: string }>
  readonly takenIn: ReadonlyArray<{
    readonly path: string
    readonly action: "update" | "archive"
    readonly revision: string
  }>
  readonly setAside: ReadonlyArray<SetAside>
  readonly settling: ReadonlyArray<string>
  readonly changedDuringCheck: ReadonlyArray<string>
}

export const MAX_MISSING_ARCHIVED = 20

const OUTSIDE_EDIT_IDENTITY = {
  actor: "user:external",
  origin: { kind: "user", via: "filesystem" },
  authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
  reason: "take in a change made outside Arden"
} as const satisfies WikiCommitIdentity & WikiWriter

const refusal = (cause: WikiError): string | undefined =>
  cause.reason === WIKI_ERROR_REASON.invalid ||
  cause.reason === WIKI_ERROR_REASON.blocked ||
  cause.reason === WIKI_ERROR_REASON.not_found ||
  cause.reason === WIKI_ERROR_REASON.conflict
    ? cause.message
    : undefined

const stateOf = (change: WorkingFileChange): string => {
  switch (change.kind) {
    case WORKING_FILE_CHANGE_KIND.changed:
      return `changed:${sha256Hex(change.content)}`
    case WORKING_FILE_CHANGE_KIND.missing:
      return "missing"
    case WORKING_FILE_CHANGE_KIND.unreadable:
      return `unreadable:${change.reason}`
  }
}

const stageRank = (c: WorkingFileChange): number => {
  if (c.kind !== WORKING_FILE_CHANGE_KIND.missing) return 0
  return isReadme(c.resource.path) ? 2 : 1
}

const compareChanges = (a: WorkingFileChange, b: WorkingFileChange): number =>
  stageRank(a) - stageRank(b) ||
  b.resource.path.split("/").length - a.resource.path.split("/").length ||
  compareCodePoints(a.resource.path, b.resource.path)

const untrackedPages = Effect.fn("Wiki.untrackedPages")(function* (
  files: ReadonlyArray<UntrackedFile>
) {
  const byPageId = new Map<string, string>()
  const byBlob = new Map<string, string>()
  for (const file of files) {
    if (file.kind !== UNTRACKED_FILE_KIND.read) continue
    byBlob.set(sha256Hex(file.content), file.path)
    const text = decodeUtf8(file.content)
    if (text === undefined) continue
    const parsed = yield* Effect.option(parseWikiPage(text))
    if (Option.isSome(parsed)) byPageId.set(parsed.value.pageId, file.path)
  }
  return { byPageId, byBlob }
})

export const makeOutsideEdits = (input: {
  readonly repository: ManagedFileRepositoryShape
  readonly spaces: SpaceStore["Service"]
  readonly snapshot: () => Effect.Effect<Snapshot, WikiError>
}): {
  check: () => Effect.Effect<OutsideEditCheck, WikiError>
  state: (path: string) => OutsideEditState | undefined
  explain: (error: WikiError) => WikiError
} => {
  const { repository, spaces } = input
  const allowed = (rules: Effect.Effect<unknown, WikiError>) =>
    rules.pipe(
      Effect.as(undefined),
      Effect.catch((cause) => {
        const refused = refusal(cause)
        return refused === undefined ? Effect.fail(cause) : Effect.succeed(refused)
      })
    )

  const decide = Effect.fn("Wiki.decideOutsideEdit")(function* (
    change: WorkingFileChange,
    pages: Snapshot,
    found: {
      readonly movedTo: (id: string, blob: string) => string | undefined
      readonly manyMissing: number | undefined
    }
  ): Effect.fn.Return<OutsideEdit, WikiError> {
    const { resource } = change
    const setAside = (reason: SetAsideReason, detail: string): SetAside => ({
      kind: "set_aside",
      pageId: resource.resourceId,
      path: resource.path,
      reason,
      detail
    })
    const record = pages.wholeSet.find((p) => p.page.pageId === resource.resourceId)
    if (record === undefined) return setAside("refused", "The file is not a Memory page")
    if (change.kind === WORKING_FILE_CHANGE_KIND.unreadable)
      return setAside("unreadable", change.reason)
    if (change.kind === WORKING_FILE_CHANGE_KIND.changed) {
      const content = decodeUtf8(change.content)
      if (content === undefined) return setAside("unreadable", "The file is not UTF-8 text")
      const refused = yield* allowed(
        replacementContent(
          "update",
          record.page.pageId,
          content,
          codeOwnedPage(resource.path)?.plainTitle
        )
      )
      return refused === undefined ? { kind: "take_in", change } : setAside("refused", refused)
    }
    const movedTo = found.movedTo(resource.resourceId, resource.blobId)
    if (movedTo !== undefined)
      return setAside(
        "moved",
        `The page is now at ${movedTo}; Arden does not take in a page moved outside`
      )
    if (found.manyMissing !== undefined)
      return setAside(
        "many_missing",
        `${found.manyMissing} pages are missing at once, more than the ${MAX_MISSING_ARCHIVED} one check archives; archive them in the app if that was meant`
      )
    return { kind: "take_in", change }
  })

  let seenBefore = new Map<string, string>()
  let leftOutByPath = new Map<string, OutsideEditState>()
  let listed = ""

  const scanAndTakeIn = Effect.fn("Wiki.scanAndTakeIn")(function* (): Effect.fn.Return<
    OutsideEditCheck,
    WikiError
  > {
    const status = yield* mapRev(repository.workingTreeStatus(UNTRACKED_PAGES), "observe")
    const before = seenBefore
    seenBefore = new Map(status.changes.map((c) => [c.resource.resourceId, stateOf(c)]))
    const takenIn: Array<OutsideEditCheck["takenIn"][number]> = []
    const setAside: Array<SetAside> = []
    const settling: Array<string> = []
    const changedDuringCheck: Array<string> = []
    const out: OutsideEditCheck = {
      takenIn,
      setAside,
      settling,
      changedDuringCheck,
      ...untrackedFiles(status.untracked)
    }
    if (status.changes.length === 0) return out
    const untracked = yield* untrackedPages(status.untracked)
    const missing = status.changes.filter((c) => c.kind === WORKING_FILE_CHANGE_KIND.missing).length
    const found = {
      movedTo: (id: string, blob: string) =>
        untracked.byPageId.get(id) ?? untracked.byBlob.get(blob),
      manyMissing: missing > MAX_MISSING_ARCHIVED ? missing : undefined
    }
    let pages = yield* input.snapshot()
    for (const change of [...status.changes].sort(compareChanges)) {
      if (before.get(change.resource.resourceId) !== stateOf(change)) {
        settling.push(change.resource.path)
        continue
      }
      const decided = yield* decide(change, pages, found)
      if (decided.kind === "set_aside") {
        setAside.push(decided)
        continue
      }
      const adopted = yield* commitOutsideChange(
        { repository, spaces },
        { ...OUTSIDE_EDIT_IDENTITY, expectedRevision: pages.head },
        decided.change
      ).pipe(Effect.result)
      if (Result.isFailure(adopted)) {
        const outcome = adoptionFailure(adopted.failure)
        if (outcome === "fail")
          return yield* mapRevisionError("observe", change.resource.resourceId)(adopted.failure)
        if (outcome === "refused") {
          setAside.push({
            kind: "set_aside",
            pageId: change.resource.resourceId,
            path: change.resource.path,
            reason: "refused",
            detail: adopted.failure.message
          })
          continue
        }
        changedDuringCheck.push(change.resource.path)
      } else {
        takenIn.push({
          path: change.resource.path,
          action: change.kind === WORKING_FILE_CHANGE_KIND.missing ? "archive" : "update",
          revision: adopted.success.commit.commitId
        })
      }
      pages = yield* input.snapshot()
    }
    return out
  })

  const state = (path: string): OutsideEditState | undefined => leftOutByPath.get(path)

  return {
    check: Effect.fn("Wiki.checkOutsideEdits")(function* () {
      const result = yield* scanAndTakeIn()
      leftOutByPath = new Map<string, OutsideEditState>([
        ...[...result.settling, ...result.changedDuringCheck].map(
          (path) => [path, { kind: "settling", path }] as const
        ),
        ...result.setAside.map(
          (i) => [i.path, { kind: "set_aside", path: i.path, detail: i.detail }] as const
        )
      ])
      const leftOut = {
        setAside: result.setAside.map((i) => `${i.path}: ${i.detail}`),
        notInMemory: result.notInMemory,
        unreadableFiles: result.unreadableFiles.map((i) => `${i.path}: ${i.reason}`)
      }
      const key = JSON.stringify(leftOut)
      if (key !== listed) {
        const first = listed === ""
        listed = key
        if (
          !(
            first &&
            leftOut.setAside.length +
              leftOut.notInMemory.length +
              leftOut.unreadableFiles.length ===
              0
          )
        )
          yield* Effect.logWarning("Memory files changed outside Arden and left out", leftOut)
      }
      return result
    }),
    state,
    explain: (error) => {
      const { cause } = error
      if (!(cause instanceof WorkingFileChangedError)) return error
      const st = state(cause.path)
      return new WikiError({
        ...error,
        message:
          st?.kind === "set_aside"
            ? `${cause.path} was changed outside Arden and Memory set that change aside: ${st.detail}. Nothing was saved. Arden cannot write this page until its file is fixed or put back.`
            : `${cause.path} was changed outside Arden and Memory has not taken that change in yet. Nothing was saved. Memory checks the files every minute and takes a change in once it stays the same for one check.`
      })
    }
  }
}

type AdoptionOutcome = "again" | "refused" | "fail"
const REFUSED_TAGS = new Set([
  "WikiCommitRuleError",
  "InvalidRevisionInputError",
  "NoChangesError",
  "RevisionContentLimitError",
  "UnsafePathError"
])
const adoptionFailure = (cause: WikiCommitError): AdoptionOutcome => {
  if (cause._tag === "RevisionConflictError" || cause._tag === "WorkingFileChangedError")
    return "again"
  if (cause._tag === "WikiError") return refusal(cause) === undefined ? "fail" : "refused"
  return REFUSED_TAGS.has(cause._tag) ? "refused" : "fail"
}

export const outsideEditNotice = (state: OutsideEditState): string =>
  state.kind === "set_aside"
    ? `This page's file was changed outside Arden and Memory set that change aside: ${state.detail}. This version stays in Memory, and writes to the page are refused until the file is fixed or put back.`
    : "This page's file was changed outside Arden; Memory takes the change in at its next check, and writes to the page are refused until then."
