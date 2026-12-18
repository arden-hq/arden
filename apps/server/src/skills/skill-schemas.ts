import { isRelativePathSegment } from "@arden-hq/protocol/common"
import {
  SkillDescriptionSchema,
  SkillNameSchema,
  SkillVersionSchema
} from "@arden-hq/protocol/effect/skills"
import { SKILL_VERSION, type SkillContent, type SkillVersion } from "@arden-hq/protocol/skills"
import { Effect, Schema } from "effect"
import { parseDocument } from "yaml"
import { skillError, type SkillOperation } from "./errors.js"
import type { SkillGroup } from "./groups.js"
import { SKILL_FILE_NAME } from "./names.js"

export const SKILL_FILE: typeof SKILL_FILE_NAME.skill = SKILL_FILE_NAME.skill
export const DISABLED_FILE: typeof SKILL_FILE_NAME.disabled = SKILL_FILE_NAME.disabled
export const MAX_SKILL_BYTES = 512 * 1024
const MAX_RESOURCE_FILES = 128
const MAX_RESOURCE_BYTES = 2 * 1024 * 1024
const MAX_RESOURCES_BYTES = 10 * 1024 * 1024

const SkillResourcePathSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
  Schema.makeFilter((value) => {
    const parts = value.split("/")
    if (value.startsWith("/") || value.includes("\\") || parts.length > 8)
      return "must be a shallow relative path"
    if (/[\u0000-\u001f\u007f]/u.test(value)) return "must not contain control characters"
    if (parts.some((part) => part.length === 0 || isRelativePathSegment(part)))
      return "must not contain empty or traversing path components"
    return ["scripts", "references", "assets"].includes(parts[0] ?? "") && parts.length > 1
      ? undefined
      : "must be inside scripts, references, or assets"
  })
)

const SkillResourceFileSchema = Schema.Struct({
  path: SkillResourcePathSchema,
  content: Schema.String.check(
    Schema.makeFilter((value) =>
      Buffer.byteLength(value, "utf8") <= MAX_RESOURCE_BYTES
        ? undefined
        : `must be at most ${MAX_RESOURCE_BYTES} bytes as UTF-8`
    )
  ),
  executable: Schema.Boolean
}).check(
  Schema.makeFilter((file) =>
    file.executable && !file.path.startsWith("scripts/")
      ? { path: ["executable"], issue: "may be true only for scripts" }
      : undefined
  )
)

export const SkillResourceFilesSchema = Schema.Array(SkillResourceFileSchema).check(
  Schema.makeFilter((files) => {
    if (files.length > MAX_RESOURCE_FILES) return `must contain at most ${MAX_RESOURCE_FILES} files`
    if (new Set(files.map((file) => file.path)).size !== files.length)
      return "must not contain duplicate paths"
    const bytes = files.reduce((total, file) => total + Buffer.byteLength(file.content, "utf8"), 0)
    return bytes <= MAX_RESOURCES_BYTES
      ? undefined
      : `must total at most ${MAX_RESOURCES_BYTES} bytes as UTF-8`
  })
)

export interface SkillRecord {
  readonly skill: {
    readonly name: string
    readonly description: string
    readonly version: SkillVersion
    readonly enabled: boolean
  }
  readonly group: SkillGroup
  readonly content: string
  readonly directory: string
  readonly identity: string
  readonly root: string
}

export interface SkillRoots {
  readonly primary: string | null
  readonly extra: ReadonlyArray<string>
}

export interface SkillLoadedContent extends SkillContent {
  readonly directory: string | null
  readonly builtin: boolean
  readonly enabled: boolean
}

export interface SkillCatalogPromptOptions {
  readonly hasTool: (name: string) => boolean
  readonly sources: ReadonlySet<string>
  readonly memoryEnabled: boolean
  readonly userFacing: boolean
  readonly omit?: ReadonlySet<string>
}

export interface SkillCreateInput {
  readonly name: string
  readonly description: string
  readonly body: string
  readonly version?: string
  readonly files?: ReadonlyArray<{
    readonly path: string
    readonly content: string
    readonly executable: boolean
  }>
}

export const declaredVersion = (version: string | undefined): SkillVersion =>
  version === undefined
    ? { kind: SKILL_VERSION.unversioned }
    : { kind: SKILL_VERSION.versioned, version }

const isName = Schema.is(SkillNameSchema)
const isDescription = Schema.is(SkillDescriptionSchema)
const isVersion = Schema.is(SkillVersionSchema)
const isToolGroup = Schema.is(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)))

interface SkillMetadata {
  readonly [field: string]: unknown
  readonly name: string
  readonly description: string
  readonly version?: string
  readonly tool_group?: string
  readonly user_invocable?: boolean
  readonly metadata?: unknown
}

const CHECKED_OPTIONAL_FIELDS: ReadonlySet<string> = new Set([
  "version",
  "tool_group",
  "user_invocable"
])

const versionOf = (value: unknown): string | undefined => {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return `${value}.0.0`
  if (typeof value !== "string") return undefined
  const parts = value.trim().replace(/^v/, "").split(".")
  const full = [...parts, "0", "0"].slice(0, 3).join(".")
  return parts.length <= 3 && isVersion(full) ? full : undefined
}

export const parseSkillMetadata = Effect.fn("Skills.parseMetadata")(function* (
  source: string,
  directoryName: string | null,
  operation: SkillOperation
) {
  const lines = source.split("\n").map((line) => line.replace(/\r$/, ""))
  if (lines[0] !== "---")
    return yield* skillError(operation, "invalid", "Skill metadata is missing")
  const closing = lines.findIndex((line, index) => index > 0 && line === "---")
  if (closing < 0) return yield* skillError(operation, "invalid", "Skill metadata is incomplete")
  const value = yield* Effect.try({
    try: () => {
      const document = parseDocument(lines.slice(1, closing).join("\n"), {
        schema: "core",
        strict: true,
        stringKeys: true,
        uniqueKeys: true
      })
      if (document.errors.length > 0) throw new Error("Invalid YAML frontmatter")
      return document.toJS({ maxAliasCount: 0 }) as unknown
    },
    catch: (cause) => skillError(operation, "invalid", "Skill metadata is invalid", cause)
  })
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return yield* skillError(operation, "invalid", "Skill metadata is not a mapping")
  const record: Readonly<Record<string, unknown>> = { ...value }
  const { name, description } = record
  if (!isName(name))
    return yield* skillError(operation, "invalid", "Skill metadata `name` is missing or invalid")
  if (!isDescription(description))
    return yield* skillError(
      operation,
      "invalid",
      "Skill metadata `description` is missing or invalid"
    )
  const version = versionOf(record["version"])
  const toolGroup = record["tool_group"]
  const userInvocable = record["user_invocable"]
  const rest = Object.fromEntries(
    Object.entries(record).filter(([field]) => !CHECKED_OPTIONAL_FIELDS.has(field))
  )
  const metadata: SkillMetadata = {
    ...rest,
    name,
    description,
    ...(version === undefined ? {} : { version }),
    ...(isToolGroup(toolGroup) ? { tool_group: toolGroup } : {}),
    ...(typeof userInvocable === "boolean" ? { user_invocable: userInvocable } : {})
  }
  if (directoryName !== null && metadata.name !== directoryName) {
    return yield* skillError(operation, "invalid", "Skill name does not match its directory")
  }
  return metadata
})
