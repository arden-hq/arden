import { Effect, Match, Schema } from "effect"

import type { WikiCommitError } from "./commit-write-types.js"

const opt = Schema.optionalKey

export const WIKI_OPERATION = {
  open: "open",
  observe: "observe",
  create: "create",
  list: "list",
  read: "read",
  update: "update",
  archive: "archive",
  merge: "merge",
  history: "history",
  restore: "restore",
  diff: "diff",
  links: "links",
  rename: "rename",
  forget: "forget"
} as const

const WikiOperationSchema = Schema.Literals(Object.values(WIKI_OPERATION))
export type WikiOperation = typeof WikiOperationSchema.Type

export class WikiPageFormatError extends Schema.TaggedError<WikiPageFormatError>()(
  "WikiPageFormatError",
  { message: Schema.String, cause: opt(Schema.Defect()) }
) {}

export const WIKI_ERROR_REASON = {
  invalid: "invalid",
  not_found: "not_found",
  conflict: "conflict",
  blocked: "blocked",
  closed: "closed",
  corrupt: "corrupt",
  storage: "storage"
} as const

export class WikiError extends Schema.TaggedError<WikiError>()("WikiError", {
  operation: WikiOperationSchema,
  reason: Schema.Literals(Object.values(WIKI_ERROR_REASON)),
  message: Schema.String,
  pageId: opt(Schema.NonEmptyString),
  currentContent: opt(Schema.String),
  currentVersion: opt(Schema.NonEmptyString),
  currentHead: opt(Schema.NullOr(Schema.NonEmptyString)),
  cause: opt(Schema.Defect())
}) {}

export const wikiError = (
  operation: WikiOperation,
  reason: WikiError["reason"],
  message: string,
  options?: {
    readonly pageId?: string
    readonly currentContent?: string
    readonly currentVersion?: string
    readonly currentHead?: string | null
    readonly cause?: unknown
  }
): WikiError =>
  new WikiError({
    operation,
    reason,
    message,
    ...(options?.pageId === undefined ? {} : { pageId: options.pageId }),
    ...(options?.currentContent === undefined ? {} : { currentContent: options.currentContent }),
    ...(options?.currentVersion === undefined ? {} : { currentVersion: options.currentVersion }),
    ...(options?.currentHead === undefined ? {} : { currentHead: options.currentHead }),
    ...(options?.cause === undefined ? {} : { cause: options.cause })
  })

const RULE_REASON: Readonly<
  Record<
    Extract<WikiCommitError, { readonly _tag: "WikiCommitRuleError" }>["rule"],
    WikiError["reason"]
  >
> = {
  names: "conflict",
  aliases: "invalid",
  size: "invalid",
  retraction: "invalid",
  records: "blocked",
  retire: "blocked",
  code_owned: "blocked",
  space: "blocked"
}

export const mapRevisionError =
  (operation: WikiOperation, pageId?: string): ((cause: WikiCommitError) => WikiError) =>
  (cause: WikiCommitError): WikiError => {
    const opts = { ...(pageId === undefined ? {} : { pageId }), cause }
    const from = (reason: WikiError["reason"]) => (found: { readonly message: string }) =>
      wikiError(operation, reason, found.message, opts)
    const invalid = from("invalid")
    return Match.valueTags(cause, {
      WikiError: (found) => new WikiError({ ...found, message: found.message, operation }),
      RevisionConflictError: from("conflict"),
      WorkingFileChangedError: (found) =>
        wikiError(
          operation,
          "blocked",
          `${found.path} was changed outside Arden and Memory has not taken that change in. Nothing was saved.`,
          opts
        ),
      CorruptRepositoryError: from("corrupt"),
      WikiCommitRuleError: (found) =>
        wikiError(operation, RULE_REASON[found.rule], found.message, opts),
      InvalidRevisionInputError: invalid,
      NoChangesError: invalid,
      RevisionContentLimitError: invalid,
      UnsafePathError: invalid,
      RepositoryClosedError: from("closed"),
      RevisionStorageError: from("storage"),
      SpaceStoreError: () =>
        wikiError(operation, "storage", "Could not check which pages Spaces own", opts),
      IdempotencyConflictError: () =>
        wikiError(operation, "storage", "internal write identity conflict", opts)
    })
  }

export const mapRev = <A, R>(
  effect: Effect.Effect<A, WikiCommitError, R>,
  operation: WikiOperation,
  pageId?: string
): Effect.Effect<A, WikiError, R> =>
  effect.pipe(Effect.mapError(mapRevisionError(operation, pageId)))
