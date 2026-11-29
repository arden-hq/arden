import { Effect, Schema } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { dirname, join } from "node:path"
import { searchSchemaSection, searchSchemaUpgrades } from "../schema/search.js"
import { SQLITE_MEMORY_FILENAME, SQLITE_SEARCH_FILENAME } from "./deps.js"

class SearchIndexError extends Schema.TaggedError<SearchIndexError>()("SearchIndexError", {
  reason: Schema.Literals(["unsupported_version", "rebuild_required", "corrupt"]),
  message: Schema.String
}) {}

export const initializeSearchIndex = Effect.fn("SqliteSearch.initialize")(function* (
  sql: SqlClient.SqlClient,
  operationalFilename: string,
  options: { readonly searchFilename?: string } = {}
) {
  const filename =
    options.searchFilename ??
    (operationalFilename === SQLITE_MEMORY_FILENAME
      ? SQLITE_MEMORY_FILENAME
      : join(dirname(operationalFilename), SQLITE_SEARCH_FILENAME))
  yield* sql.unsafe("ATTACH DATABASE ? AS search", [filename])
  const versions = yield* sql.unsafe<{ readonly user_version: number }>(
    "PRAGMA search.user_version"
  )
  const version = versions[0]?.user_version
  if (version === undefined) {
    return yield* new SearchIndexError({
      reason: "corrupt",
      message: "Search schema version is unreadable"
    })
  }
  const upgradable = version !== 0 && version < searchSchemaSection.version
  if (upgradable) {
    for (let from = version; from < searchSchemaSection.version; from += 1) {
      const steps = searchSchemaUpgrades[from]
      if (steps === undefined) {
        return yield* new SearchIndexError({
          reason: "unsupported_version",
          message: `Search schema version ${String(from)} cannot be upgraded`
        })
      }
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            for (const statement of steps) yield* sql.unsafe(statement)
            yield* sql.unsafe(`PRAGMA search.user_version = ${String(from + 1)}`)
          })
        )
        .pipe(Effect.provideService(SqlClient.SqlClient, sql))
    }
  }
  const current = upgradable ? searchSchemaSection.version : version
  if (current !== 0 && current !== searchSchemaSection.version) {
    return yield* new SearchIndexError({
      reason: "unsupported_version",
      message: `Search schema version ${String(current)} is not supported`
    })
  }
  const existing = yield* sql<{ readonly name: string }>`
    SELECT name FROM search.sqlite_schema WHERE type = 'table' LIMIT 1
  `
  if (current === 0 && existing.length > 0) {
    return yield* new SearchIndexError({
      reason: "rebuild_required",
      message: "Unversioned search database must be rebuilt"
    })
  }
  if (current === 0) {
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          for (const statement of searchSchemaSection.statements) yield* sql.unsafe(statement)
          yield* sql.unsafe(`PRAGMA search.user_version = ${searchSchemaSection.version}`)
        })
      )
      .pipe(Effect.provideService(SqlClient.SqlClient, sql))
  }
})
