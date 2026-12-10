import type {
  CommitInput,
  ManagedFileRepositoryShape,
  ResourceVersion,
  RevisionError
} from "@arden-hq/revisions/effect"
import { Schema } from "effect"

import type { SpaceStore, SpaceStoreError } from "../persistence/spaces/store.js"
import type { WikiLocationAuthority } from "./authority.js"
import type { WikiError } from "./errors.js"
import type { WikiCommitOrigin } from "./origin.js"
import { formatRedirectPage } from "./page.js"

export interface WikiWriter {
  readonly origin: WikiCommitOrigin
  readonly authority: WikiLocationAuthority
}

type WikiPageOperation = CommitInput["operations"][number]
type Operation<Tag extends WikiPageOperation["_tag"]> = Extract<
  WikiPageOperation,
  { readonly _tag: Tag }
>

export const WIKI_PAGE_ACTION = {
  create: "create",
  newPage: "new_page",
  publish: "publish",
  edit: "edit",
  restoreVersion: "restore_version",
  merge: "merge",
  move: "move",
  archive: "archive",
  restoreArchived: "restore_archived"
} as const

export type WikiWrite =
  | {
      readonly action: typeof WIKI_PAGE_ACTION.create | typeof WIKI_PAGE_ACTION.newPage
      readonly operation: Operation<"Create">
    }
  | {
      readonly action: typeof WIKI_PAGE_ACTION.publish
      readonly operation: Operation<"Create" | "Update">
    }
  | {
      readonly action:
        | typeof WIKI_PAGE_ACTION.edit
        | typeof WIKI_PAGE_ACTION.restoreVersion
        | typeof WIKI_PAGE_ACTION.merge
      readonly operation: Operation<"Update">
    }
  | { readonly action: typeof WIKI_PAGE_ACTION.move; readonly operation: Operation<"Move"> }
  | {
      readonly action: typeof WIKI_PAGE_ACTION.archive
      readonly operation: Operation<"Archive">
      readonly cascade: boolean
    }
  | {
      readonly action: typeof WIKI_PAGE_ACTION.restoreArchived
      readonly operation: Operation<"Restore">
    }

export type WikiPageAction = WikiWrite["action"]
export type PageVersion = Pick<ResourceVersion, "resourceId" | "versionId">

const encoder = new TextEncoder()
export const decoder = new TextDecoder()

const created = (resourceId: string, path: string, content: string): Operation<"Create"> => ({
  _tag: "Create",
  resourceId,
  path,
  content: encoder.encode(content)
})

const updated = (page: PageVersion, content: string): Operation<"Update"> => ({
  _tag: "Update",
  resourceId: page.resourceId,
  expectedVersion: page.versionId,
  content: encoder.encode(content)
})

export const createPage = (resourceId: string, path: string, content: string): WikiWrite => ({
  action: "create",
  operation: created(resourceId, path, content)
})
export const newPage = (resourceId: string, path: string, content: string): WikiWrite => ({
  action: "new_page",
  operation: created(resourceId, path, content)
})
export const updatePage = (page: PageVersion, content: string): WikiWrite => ({
  action: "edit",
  operation: updated(page, content)
})
export const publishReport = (
  page: PageVersion | { readonly resourceId: string; readonly path: string },
  content: string
): WikiWrite => ({
  action: "publish",
  operation:
    "versionId" in page ? updated(page, content) : created(page.resourceId, page.path, content)
})
export const restoreVersion = (page: PageVersion, content: string): WikiWrite => ({
  action: "restore_version",
  operation: updated(page, content)
})
export const mergePage = (
  page: PageVersion,
  redirect: { readonly pageId: string; readonly title: string; readonly redirectTo: string }
): WikiWrite => ({ action: "merge", operation: updated(page, formatRedirectPage(redirect)) })
export const movePage = (page: PageVersion, path: string, content?: string): WikiWrite => ({
  action: "move",
  operation: {
    _tag: "Move",
    resourceId: page.resourceId,
    expectedVersion: page.versionId,
    path,
    ...(content === undefined ? {} : { content: encoder.encode(content) })
  }
})
export const archivePage = (page: PageVersion): WikiWrite => ({
  action: "archive",
  operation: { _tag: "Archive", resourceId: page.resourceId, expectedVersion: page.versionId },
  cascade: false
})
export const cascadeArchivePage = (page: PageVersion): WikiWrite => ({
  action: "archive",
  operation: { _tag: "Archive", resourceId: page.resourceId, expectedVersion: page.versionId },
  cascade: true
})
export const restoreArchivedPage = (page: PageVersion): WikiWrite => ({
  action: "restore_archived",
  operation: { _tag: "Restore", resourceId: page.resourceId, expectedVersion: page.versionId }
})

export class WikiCommitRuleError extends Schema.TaggedError<WikiCommitRuleError>()(
  "WikiCommitRuleError",
  {
    rule: Schema.Literals([
      "aliases",
      "size",
      "records",
      "retire",
      "code_owned",
      "retraction",
      "space",
      "names"
    ] as const),
    message: Schema.String
  }
) {}

export type WikiCommitError = RevisionError | SpaceStoreError | WikiCommitRuleError | WikiError

export interface WikiCommitPoint {
  readonly repository: ManagedFileRepositoryShape
  readonly spaces: Pick<SpaceStore["Service"], "activeBindings" | "get">
}
