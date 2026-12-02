import { Context, Effect, Schema } from "effect"

export const SAVED_SCRIPT_STATUS = {
  active: "active",
  archived: "archived"
} as const

export type SavedScriptStatus = (typeof SAVED_SCRIPT_STATUS)[keyof typeof SAVED_SCRIPT_STATUS]

export const SAVED_SCRIPT_SLUG_PATTERN = /^[a-z][a-z0-9-]{0,63}$/u

export const MAX_TOTAL_STATE_BYTES = 4 * 1024 * 1024

export interface ParsedScriptRef {
  readonly slug: string
  readonly version: number | undefined
}

export const parseSavedScriptRef = (raw: string): ParsedScriptRef | undefined => {
  const trimmed = raw.trim()
  const atIndex = trimmed.indexOf("@")
  if (atIndex === -1) {
    return SAVED_SCRIPT_SLUG_PATTERN.test(trimmed)
      ? { slug: trimmed, version: undefined }
      : undefined
  }
  const slug = trimmed.slice(0, atIndex)
  const suffix = trimmed.slice(atIndex + 1)
  if (!SAVED_SCRIPT_SLUG_PATTERN.test(slug)) return undefined
  const match = /^v([1-9]\d*)$/u.exec(suffix)
  if (match === null) return undefined
  const version = Number(match[1])
  return Number.isSafeInteger(version) ? { slug, version } : undefined
}

export const extractSubScriptRefs = (code: string): ReadonlyArray<ParsedScriptRef> => {
  const bySlug = new Map<string, ParsedScriptRef>()
  const pattern = /scripts\.run\s*\(\s*["']([^"']+)["']/gu
  for (const match of code.matchAll(pattern)) {
    const raw = match[1]
    if (raw === undefined) continue
    const parsed = parseSavedScriptRef(raw)
    if (parsed === undefined) continue
    const prev = bySlug.get(parsed.slug)
    if (prev === undefined || (prev.version === undefined && parsed.version !== undefined)) {
      bySlug.set(parsed.slug, parsed)
    }
  }
  return [...bySlug.values()]
}

export interface SavedScriptRevision {
  readonly slug: string
  readonly version: number
  readonly code: string
  readonly codeSha256: string
  readonly allowedTools: ReadonlyArray<string> | undefined
  readonly notes: string | undefined
  readonly createdAt: string
}

export interface SavedScriptSummary {
  readonly slug: string
  readonly spaceId: string | undefined
  readonly description: string
  readonly tags: ReadonlyArray<string>
  readonly inputs: Readonly<Record<string, Schema.Json>>
  readonly allowedTools: ReadonlyArray<string> | undefined
  readonly activeVersion: number
  readonly status: SavedScriptStatus
  readonly runCount: number
  readonly failureCount: number
  readonly lastRunAt: string | undefined
  readonly lastError: string | undefined
  readonly createdAt: string
  readonly updatedAt: string
}

export interface SavedScriptDetail extends SavedScriptSummary {
  readonly version: number
  readonly code: string
  readonly codeSha256: string
  readonly notes: string | undefined
  readonly revisions: ReadonlyArray<Omit<SavedScriptRevision, "code">>
  readonly stateKeys: ReadonlyArray<string>
}

export interface SaveScriptInput {
  readonly slug: string
  readonly spaceId?: string | null | undefined
  readonly description: string
  readonly code: string
  readonly tags?: ReadonlyArray<string> | undefined
  readonly inputs?: Readonly<Record<string, Schema.Json>> | undefined
  readonly allowedTools?: ReadonlyArray<string> | null | undefined
  readonly notes?: string | undefined
}

export interface SaveScriptResult {
  readonly script: SavedScriptSummary
  readonly created: boolean
  readonly unchanged: boolean
  readonly version: number
}

export type ScriptStateOp =
  | { readonly kind: "put"; readonly key: string; readonly value: Schema.Json }
  | { readonly kind: "delete"; readonly key: string }

export interface SavedScriptStateSnapshot {
  readonly version: number
  readonly values: Readonly<Record<string, Schema.Json>>
}

export interface ScriptStateBatchEntry {
  readonly slug: string
  readonly expectedVersion: number
  readonly ops: ReadonlyArray<ScriptStateOp>
}

export interface SavedScriptDependents {
  readonly automations: ReadonlyArray<{
    readonly name: string
    readonly enabled: boolean
  }>
  readonly scripts: ReadonlyArray<{
    readonly slug: string
    readonly version: number
  }>
  readonly workflows: ReadonlyArray<string>
}

export class SavedScriptStoreError extends Schema.TaggedError<SavedScriptStoreError>()(
  "SavedScriptStoreError",
  {
    reason: Schema.Literals(["invalid", "not_found", "conflict", "storage"] as const),
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

export class SavedScriptStore extends Context.Service<
  SavedScriptStore,
  {
    readonly save: (
      input: SaveScriptInput
    ) => Effect.Effect<SaveScriptResult, SavedScriptStoreError>
    readonly get: (
      slug: string,
      version?: number,
      options?: { readonly spaceId?: string | null | undefined }
    ) => Effect.Effect<SavedScriptDetail | undefined, SavedScriptStoreError>
    readonly search: (options: {
      readonly query?: string
      readonly spaceId?: string | null | undefined
      readonly includeArchived?: boolean
      readonly limit?: number
    }) => Effect.Effect<ReadonlyArray<SavedScriptSummary>, SavedScriptStoreError>
    readonly rollback: (
      slug: string,
      version: number
    ) => Effect.Effect<SavedScriptSummary, SavedScriptStoreError>
    readonly setStatus: (
      slug: string,
      status: SavedScriptStatus
    ) => Effect.Effect<SavedScriptSummary, SavedScriptStoreError>
    readonly remove: (slug: string) => Effect.Effect<boolean, SavedScriptStoreError>
    readonly dependents: (
      slug: string
    ) => Effect.Effect<SavedScriptDependents, SavedScriptStoreError>
    readonly recordRun: (input: {
      readonly slug: string
      readonly ok: boolean
      readonly error?: string
    }) => Effect.Effect<void, SavedScriptStoreError>
    readonly loadState: (
      slug: string
    ) => Effect.Effect<SavedScriptStateSnapshot, SavedScriptStoreError>
    readonly commitStateBatch: (
      entries: ReadonlyArray<ScriptStateBatchEntry>
    ) => Effect.Effect<void, SavedScriptStoreError>
    readonly clearState: (slug: string) => Effect.Effect<number, SavedScriptStoreError>
  }
>()("@arden-hq/server/persistence/SavedScriptStore") {}
