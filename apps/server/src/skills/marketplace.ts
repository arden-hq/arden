import { isRelativePathSegment, parseJsonBody } from "@arden-hq/protocol/common"
import {
  MarketplaceSkillSearchTextSchema,
  MarketplaceSkillSourceSchema,
  SkillNameSchema,
  marketplaceSkillId,
  readMarketplaceSkillId,
  type MarketplaceSkillAddress
} from "@arden-hq/protocol/effect/skills"
import type { MarketplaceSkill, SkillInstallReceipt } from "@arden-hq/protocol/skills"
import { ERRNO, isErrnoCode } from "@arden-hq/std/errors"
import { Effect, Schema } from "effect"
import { lstat, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { currentMillis } from "../runtime/clock.js"
import { SKILL_ERROR_REASON, SKILL_OPERATION, skillError, type SkillError } from "./errors.js"
import { GIT_DIRECTORY, GIT_TREE_TYPE, SKILL_FILE_NAME, SKILL_TREE_MODE } from "./names.js"
import { declaredVersion, parseSkillMetadata } from "./skill-schemas.js"

const SEARCH_ROOT = "https://skills.sh/api/search"
const POPULAR_ROOT = "https://skills.sh/api/skills/all-time/0"
const GITHUB_API_ROOT = "https://api.github.com/repos"
const GITHUB_RAW_ROOT = "https://raw.githubusercontent.com"
const REQUEST_TIMEOUT_MS = 20_000
const MAX_SEARCH_ITEMS = 200
const MAX_REPO_TREE_ITEMS = 50_000
const MAX_SKILL_FILES = 128
const MAX_FILE_BYTES = 2 * 1024 * 1024
const MAX_SKILL_BYTES = 10 * 1024 * 1024
const MAX_SKILL_FILE_BYTES = 512 * 1024
const POPULAR_LIMIT = 12
const POPULAR_CACHE_MS = 60 * 60 * 1_000

const ProviderSkillFields = {
  skillId: Schema.String,
  name: Schema.String,
  installs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  source: Schema.String
} as const

const boundedSkills = <S extends Schema.Top>(item: S) =>
  Schema.Struct({
    skills: Schema.Array(item).check(
      Schema.makeFilter((skills) =>
        skills.length <= MAX_SEARCH_ITEMS
          ? undefined
          : `must contain at most ${MAX_SEARCH_ITEMS} skills`
      )
    )
  })

const ProviderSearchSchema = boundedSkills(
  Schema.Struct({ id: Schema.String, ...ProviderSkillFields })
)
const ProviderPopularSchema = boundedSkills(Schema.Struct(ProviderSkillFields))
const CommitSchema = Schema.Struct({ sha: Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/)) })

const safeRelativePath = (maxLen: number, maxDepth: number, checkReserved: boolean) =>
  Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(maxLen),
    Schema.makeFilter((value) => {
      const parts = value.split("/")
      if (value.startsWith("/") || value.includes("\\") || parts.length > maxDepth)
        return checkReserved ? "must be a shallow relative path" : "must be a bounded relative path"
      if (/[\u0000-\u001f\u007f]/.test(value)) return "must not contain control characters"
      if (parts.some((part) => part.length === 0 || isRelativePathSegment(part)))
        return "must not contain empty or traversing path components"
      if (checkReserved && (parts.includes(GIT_DIRECTORY) || value === SKILL_FILE_NAME.disabled))
        return "contains a reserved local path"
      return undefined
    })
  )

const RepositoryTreeSchema = Schema.Struct({
  tree: Schema.Array(
    Schema.Struct({
      path: safeRelativePath(1_024, 32, false),
      mode: Schema.String,
      type: Schema.String,
      size: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))
    })
  ).check(
    Schema.makeFilter((tree) =>
      tree.length <= MAX_REPO_TREE_ITEMS
        ? undefined
        : `must contain at most ${MAX_REPO_TREE_ITEMS} entries`
    )
  ),
  truncated: Schema.Boolean
}).check(
  Schema.makeFilter((value) =>
    value.truncated ? { path: ["truncated"], issue: "must be false" } : undefined
  )
)

const RelativeFilePathSchema = safeRelativePath(512, 8, true)

const SkillTreeSchema = Schema.Struct({
  tree: Schema.Array(
    Schema.Union([
      Schema.Struct({
        path: RelativeFilePathSchema,
        mode: Schema.Literals([SKILL_TREE_MODE.regular, SKILL_TREE_MODE.executable] as const),
        type: Schema.Literal(GIT_TREE_TYPE.blob),
        size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
      }),
      Schema.Struct({
        path: RelativeFilePathSchema,
        mode: Schema.Literal(SKILL_TREE_MODE.directory),
        type: Schema.Literal(GIT_TREE_TYPE.tree)
      })
    ])
  ),
  truncated: Schema.Literal(false)
}).check(
  Schema.makeFilter((value) => {
    const files = value.tree.filter((entry) => entry.type === GIT_TREE_TYPE.blob)
    if (files.length > MAX_SKILL_FILES)
      return { path: ["tree"], issue: `must contain at most ${MAX_SKILL_FILES} files` }
    if (files.some((file) => file.size > MAX_FILE_BYTES))
      return { path: ["tree"], issue: `contains a file larger than ${MAX_FILE_BYTES} bytes` }
    if (new Set(value.tree.map((entry) => entry.path)).size !== value.tree.length)
      return { path: ["tree"], issue: "contains duplicate paths" }
    for (const file of files) {
      const parts = file.path.split("/")
      for (let i = 1; i < parts.length; i += 1) {
        if (files.some((c) => c.path === parts.slice(0, i).join("/")))
          return { path: ["tree"], issue: "contains a file used as a directory" }
      }
    }
    return files.reduce((sum, f) => sum + f.size, 0) <= MAX_SKILL_BYTES
      ? undefined
      : { path: ["tree"], issue: `must total at most ${MAX_SKILL_BYTES} bytes` }
  })
)

const isSkillName = Schema.is(SkillNameSchema)
const isMarketplaceSource = Schema.is(MarketplaceSkillSourceSchema)

type MarketplaceFetch = (input: string, init?: RequestInit) => Promise<Response>
type MarketplaceCatalogItem = Omit<MarketplaceSkill, "installed">

interface RemoteSkillFile {
  readonly path: string
  readonly size: number
  readonly executable: boolean
}

export interface SkillMarketplaceSource {
  readonly popular: (
    installedNames: ReadonlySet<string>
  ) => Effect.Effect<ReadonlyArray<MarketplaceSkill>, SkillError>
  readonly search: (
    query: string,
    installedNames: ReadonlySet<string>
  ) => Effect.Effect<ReadonlyArray<MarketplaceSkill>, SkillError>
  readonly install: (root: string, id: string) => Effect.Effect<SkillInstallReceipt, SkillError>
}

export interface SkillMarketplaceOptions {
  readonly fetch?: MarketplaceFetch
  readonly now?: () => number
  readonly cacheTtlMs?: number
}

const toMarketplaceItem = (skill: {
  readonly skillId: string
  readonly source: string
  readonly installs: number
}): MarketplaceCatalogItem | undefined => {
  if (!isSkillName(skill.skillId) || !isMarketplaceSource(skill.source)) return undefined
  const id = marketplaceSkillId({ source: skill.source, name: skill.skillId })
  return {
    id,
    name: skill.skillId,
    author: skill.source.slice(0, skill.source.indexOf("/")),
    source: skill.source,
    installs: skill.installs,
    url: `https://skills.sh/${id}`
  }
}

const request = Effect.fn("SkillMarketplace.request")(function* (
  fetcher: MarketplaceFetch,
  url: string,
  operation: "marketplace" | "install"
) {
  const response = yield* Effect.tryPromise({
    try: () =>
      fetcher(url, {
        headers: { accept: "application/json", "user-agent": "Arden-Skills" },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      }),
    catch: (cause) =>
      skillError(operation, "unavailable", "Skill marketplace is unavailable", cause)
  })
  if (!response.ok) {
    const reason =
      operation === SKILL_OPERATION.install && response.status === 404
        ? SKILL_ERROR_REASON.not_found
        : SKILL_ERROR_REASON.unavailable
    return yield* skillError(operation, reason, "Skill marketplace is unavailable")
  }
  return response
})

const requestJson = Effect.fn("SkillMarketplace.requestJson")(function* <A>(
  fetcher: MarketplaceFetch,
  url: string,
  schema: Schema.Decoder<A, never>,
  operation: "marketplace" | "install"
) {
  const response = yield* request(fetcher, url, operation)
  const raw = yield* Effect.tryPromise({
    try: () => parseJsonBody(response),
    catch: (cause) =>
      skillError(operation, "unavailable", "Skill marketplace returned invalid data", cause)
  })
  return yield* Schema.decodeUnknownEffect(schema)(raw, { onExcessProperty: "preserve" }).pipe(
    Effect.mapError((cause) =>
      skillError(operation, "unavailable", "Skill marketplace returned invalid data", cause)
    )
  )
})

const searchMarketplace = Effect.fn("SkillMarketplace.searchSource")(function* (
  fetcher: MarketplaceFetch,
  query: string,
  limit = 25
) {
  const safeQuery = yield* Schema.decodeUnknownEffect(MarketplaceSkillSearchTextSchema)(query).pipe(
    Effect.mapError((cause) =>
      skillError("marketplace", "invalid", "Marketplace search is invalid", cause)
    )
  )
  const url = new URL(SEARCH_ROOT)
  url.searchParams.set("q", safeQuery)
  url.searchParams.set("limit", String(Math.max(1, Math.min(MAX_SEARCH_ITEMS, Math.trunc(limit)))))
  const response = yield* requestJson(fetcher, url.href, ProviderSearchSchema, "marketplace")
  const seen = new Set<string>()
  return response.skills.flatMap((skill): ReadonlyArray<MarketplaceCatalogItem> => {
    const item = toMarketplaceItem(skill)
    if (item === undefined || skill.id !== item.id || seen.has(item.id)) return []
    seen.add(item.id)
    return [item]
  })
})

const resolveRemoteSkill = Effect.fn("SkillMarketplace.resolveRemoteSkill")(function* (
  fetcher: MarketplaceFetch,
  address: MarketplaceSkillAddress
) {
  const { source, name } = address
  const safeId = marketplaceSkillId(address)
  const results = yield* searchMarketplace(fetcher, name, MAX_SEARCH_ITEMS).pipe(
    Effect.mapError((error) => skillError("install", error.reason, error.message, error))
  )
  if (!results.some((item) => item.id === safeId)) {
    return yield* skillError("install", "not_found", "Marketplace skill was not found")
  }
  const sourcePath = source.split("/").map(encodeURIComponent).join("/")
  const commit = yield* requestJson(
    fetcher,
    `${GITHUB_API_ROOT}/${sourcePath}/commits/HEAD`,
    CommitSchema,
    "install"
  )
  const repository = yield* requestJson(
    fetcher,
    `${GITHUB_API_ROOT}/${sourcePath}/git/trees/${commit.sha}?recursive=1`,
    RepositoryTreeSchema,
    "install"
  )
  const suffix = `/${name}/SKILL.md`
  const roots = new Set(
    repository.tree
      .filter((entry) => entry.type === GIT_TREE_TYPE.blob)
      .map((entry) => entry.path)
      .filter((path) => path === `${name}/SKILL.md` || path.endsWith(suffix))
      .map((path) => path.slice(0, -"/SKILL.md".length))
  )
  if (roots.size !== 1) {
    return yield* skillError(
      "install",
      "invalid",
      roots.size === 0 ? "Marketplace skill has no SKILL.md" : "Marketplace skill path is ambiguous"
    )
  }
  const rootPath = [...roots][0]
  if (rootPath === undefined) {
    return yield* skillError("install", "invalid", "Marketplace skill path is invalid")
  }
  const prefix = `${rootPath}/`
  const selected = yield* Schema.decodeUnknownEffect(SkillTreeSchema)(
    {
      truncated: false as const,
      tree: repository.tree
        .filter((entry) => entry.path.startsWith(prefix))
        .map((entry) => ({ ...entry, path: entry.path.slice(prefix.length) }))
    },
    { onExcessProperty: "preserve" }
  ).pipe(
    Effect.mapError((cause) =>
      skillError("install", "unavailable", "Skill marketplace returned invalid data", cause)
    )
  )
  const files = selected.tree.flatMap((entry): ReadonlyArray<RemoteSkillFile> =>
    entry.type === GIT_TREE_TYPE.blob
      ? [
          {
            path: entry.path,
            size: entry.size,
            executable: entry.mode === SKILL_TREE_MODE.executable
          }
        ]
      : []
  )
  if (!files.some((file) => file.path === SKILL_FILE_NAME.skill)) {
    return yield* skillError("install", "invalid", "Marketplace skill has no SKILL.md")
  }
  return { id: safeId, name, source, commit: commit.sha, rootPath, files }
})

const install = Effect.fn("SkillMarketplace.install")(function* (
  fetcher: MarketplaceFetch,
  root: string,
  id: string
) {
  const address = readMarketplaceSkillId(id)
  if (address === undefined)
    return yield* skillError("install", "invalid", "Marketplace skill ID is invalid")
  const skill = yield* resolveRemoteSkill(fetcher, address)
  const target = join(root, skill.name)
  const exists = yield* Effect.tryPromise({ try: () => lstat(target), catch: (c) => c }).pipe(
    Effect.as(true),
    Effect.catch((cause) =>
      isErrnoCode(cause, ERRNO.ENOENT)
        ? Effect.succeed(false)
        : Effect.fail(skillError("install", "storage", "Skill storage is unavailable", cause))
    )
  )
  if (exists)
    return yield* skillError("install", "invalid", `Skill ${skill.name} is already installed`)

  const workspace = yield* Effect.tryPromise({
    try: () => mkdtemp(join(root, ".marketplace-")),
    catch: (cause) =>
      skillError("install", "storage", "Skill staging directory is unavailable", cause)
  })
  const staging = join(workspace, skill.name)
  const sourceEnc = skill.source.split("/").map(encodeURIComponent).join("/")
  return yield* Effect.gen(function* () {
    const downloaded = yield* Effect.forEach(
      skill.files,
      Effect.fn("SkillMarketplace.downloadFile")(function* (file) {
        const pathEnc = `${skill.rootPath}/${file.path}`
          .split("/")
          .map(encodeURIComponent)
          .join("/")
        const response = yield* request(
          fetcher,
          `${GITHUB_RAW_ROOT}/${sourceEnc}/${skill.commit}/${pathEnc}`,
          "install"
        )
        const bytes = yield* Effect.tryPromise({
          try: async () => new Uint8Array(await response.arrayBuffer()),
          catch: (cause) =>
            skillError(
              "install",
              "unavailable",
              "Marketplace skill file could not be downloaded",
              cause
            )
        })
        if (bytes.byteLength !== file.size || bytes.byteLength > MAX_FILE_BYTES) {
          return yield* skillError(
            "install",
            "unavailable",
            "Marketplace skill file size changed during download"
          )
        }
        return { path: file.path, bytes, executable: file.executable }
      }),
      { concurrency: 8 }
    )
    const skillFile = downloaded.find((file) => file.path === SKILL_FILE_NAME.skill)
    if (skillFile === undefined)
      return yield* skillError("install", "invalid", "Marketplace skill has no SKILL.md")
    if (skillFile.bytes.byteLength > MAX_SKILL_FILE_BYTES)
      return yield* skillError("install", "invalid", "SKILL.md is too large")
    const content = yield* Effect.try({
      try: () => new TextDecoder("utf-8", { fatal: true }).decode(skillFile.bytes),
      catch: (cause) => skillError("install", "invalid", "SKILL.md is not valid UTF-8", cause)
    })
    const metadata = yield* parseSkillMetadata(content, skill.name, "install")

    yield* Effect.tryPromise({
      try: () => mkdir(staging),
      catch: (cause) => skillError("install", "storage", "Skill could not be staged", cause)
    })
    yield* Effect.forEach(
      downloaded,
      (file) => {
        const destination = join(staging, ...file.path.split("/"))
        return Effect.tryPromise({
          try: async () => {
            await mkdir(dirname(destination), { recursive: true })
            await writeFile(destination, file.bytes, {
              flag: "wx",
              mode: file.executable ? 0o700 : 0o600
            })
            const written = await lstat(destination)
            if (
              !written.isFile() ||
              written.isSymbolicLink() ||
              written.size !== file.bytes.byteLength
            )
              throw new Error("Written file did not match the validated marketplace file")
          },
          catch: (cause) => skillError("install", "storage", "Skill could not be staged", cause)
        })
      },
      { concurrency: 8, discard: true }
    )
    yield* Effect.tryPromise({
      try: () => rename(staging, target),
      catch: (cause) => skillError("install", "storage", "Skill could not be installed", cause)
    })
    return {
      status: "installed",
      name: metadata.name,
      description: metadata.description,
      version: declaredVersion(metadata.version)
    } satisfies SkillInstallReceipt
  }).pipe(
    Effect.ensuring(
      Effect.promise(() => rm(workspace, { recursive: true, force: true }).catch(() => undefined))
    )
  )
})

const withInstalled = (
  items: ReadonlyArray<MarketplaceCatalogItem>,
  installedNames: ReadonlySet<string>
): ReadonlyArray<MarketplaceSkill> =>
  items.map((item) => ({ ...item, installed: installedNames.has(item.name) }))

export const makeSkillMarketplace = (
  options: SkillMarketplaceOptions = {}
): SkillMarketplaceSource => {
  const fetcher = options.fetch ?? ((input, init) => globalThis.fetch(input, init))
  const now = options.now ?? currentMillis
  const cacheTtlMs = options.cacheTtlMs ?? POPULAR_CACHE_MS
  let cachedPopular:
    | { readonly expiresAt: number; readonly items: ReadonlyArray<MarketplaceCatalogItem> }
    | undefined

  const popular = Effect.fn("SkillMarketplace.popularSource")(function* () {
    if (cachedPopular !== undefined && cachedPopular.expiresAt > now()) return cachedPopular.items
    const response = yield* requestJson(fetcher, POPULAR_ROOT, ProviderPopularSchema, "marketplace")
    const seen = new Set<string>()
    const items = response.skills
      .flatMap((skill): ReadonlyArray<MarketplaceCatalogItem> => {
        const item = toMarketplaceItem(skill)
        if (item === undefined || seen.has(item.id)) return []
        seen.add(item.id)
        return [item]
      })
      .sort((left, right) => right.installs - left.installs || left.id.localeCompare(right.id))
      .slice(0, POPULAR_LIMIT)
    if (items.length === 0)
      return yield* skillError(
        "marketplace",
        "unavailable",
        "Skill marketplace has no available skills"
      )
    cachedPopular = { expiresAt: now() + cacheTtlMs, items }
    return items
  })

  return {
    popular: Effect.fn("SkillMarketplace.popular")(function* (installedNames) {
      return withInstalled(yield* popular(), installedNames)
    }),
    search: Effect.fn("SkillMarketplace.search")(function* (query, installedNames) {
      return withInstalled(yield* searchMarketplace(fetcher, query), installedNames)
    }),
    install: (root, id) => install(fetcher, root, id)
  }
}
