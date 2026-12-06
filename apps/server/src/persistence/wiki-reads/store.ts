import { Context, Effect, Schema } from "effect"

export interface WikiPageReadStat {
  readonly pageId: string
  readonly readCount: number
  readonly lastReadAt: string
}

export class WikiReadStoreError extends Schema.TaggedError<WikiReadStoreError>()(
  "WikiReadStoreError",
  {
    operation: Schema.Literals(["record", "list"]),
    message: Schema.NonEmptyString,
    cause: Schema.optionalKey(Schema.Unknown)
  }
) {}

export class WikiReadStore extends Context.Service<
  WikiReadStore,
  {
    readonly recordRead: (pageId: string) => Effect.Effect<void, WikiReadStoreError>
    readonly listAll: () => Effect.Effect<ReadonlyMap<string, WikiPageReadStat>, WikiReadStoreError>
    readonly recordingSince: () => Effect.Effect<string | null, WikiReadStoreError>
  }
>()("arden/persistence/WikiReadStore") {}
