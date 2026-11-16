# Dependency patches

Bun applies each patch in this folder. `package.json` and `bun.lock` name the patched version.

## `effect@4.0.0-beta.107.patch`

Effect SQL must not run `ROLLBACK` when `BEGIN` or `SAVEPOINT` failed. The patch keeps the first failure of a transaction start. Connection cleanup still runs. A transaction that started keeps the normal commit and rollback behavior.

The same patch is in the engine repository. Remove it when an Effect upgrade includes the fix.

## `@kitlangton%2Frolling-number@0.3.0.patch`

The package ships its React adapter with `react/jsx-dev-runtime`. Its `jsxDEV` does not exist in production React. The patch changes those calls to `jsx` and `jsxs`. It keeps static child arrays.

Remove it when the package ships an adapter that works in production.

## `oxlint@1.87.0.patch`

oxlint's bundled selector matcher (esquery over estraverse) copied the table of visitor keys, about 170 entries, at the start of every `:has(...)` test. The desktop's source contracts run millions of those tests, and the copies took 150 of the 180 seconds of a renderer lint. The patch builds the merged table once per key set and reuses it. Matching is unchanged.

Remove it when an oxlint upgrade stops copying the table (1.94.0 still does).
