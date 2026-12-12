import { isRelativePathSegment } from "@arden-hq/protocol/common"
import {
  SkillDescriptionSchema,
  SkillNameSchema,
  SkillVersionSchema,
  splitMarketplaceSkillId
} from "@arden-hq/protocol/effect/skills"
import {
  SKILL_PLACE,
  type MarketplaceSkill,
  type Skill,
  type SkillContent,
  type SkillInstallReceipt,
  type SkillRemoveReceipt,
  type SkillToggleReceipt
} from "@arden-hq/protocol/skills"
import { countOf, formatBytes } from "@arden-hq/std/count"
import { ERRNO, isErrnoCode } from "@arden-hq/std/errors"
import { Context, Effect, Layer, Schema } from "effect"
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  unlink,
  writeFile
} from "node:fs/promises"
import { dirname, join } from "node:path"
import { stringify } from "yaml"
import { authoredSkillDirectory } from "../prompts/catalog.js"
import { renderPromptSection } from "../prompts/format.js"
import { atomicCompareAndSwap } from "../storage/local-revision.js"
import {
  BUILT_IN_LIST,
  advertisedBuiltIns,
  builtInLoaded,
  builtInSkillByName,
  builtInUnchangeable,
  isBuiltInSkillName,
  reservedName
} from "./builtin.js"
import { SKILL_ERROR_REASON, SkillError, skillError, type SkillOperation } from "./errors.js"
import {
  makeSkillMarketplace,
  type SkillMarketplaceOptions,
  type SkillMarketplaceSource
} from "./marketplace.js"
import {
  DISABLED_FILE,
  MAX_CATALOG_CHARS,
  MAX_SKILL_BYTES,
  SKILL_FILE,
  SkillResourceFilesSchema,
  declaredVersion,
  parseSkillMetadata,
  type SkillCatalogPromptOptions,
  type SkillCreateInput,
  type SkillLoadedContent,
  type SkillRecord,
  type SkillRoots
} from "./skill-schemas.js"

const MAX_REFERENCE_BYTES = 128 * 1024

export interface SkillUpdateInput {
  readonly name: string
  readonly expected_sha256: string
  readonly resource?: string
  readonly content: string
}

const SkillReferencePathSchema = Schema.String.check(
  Schema.isMaxLength(512),
  Schema.makeFilter((value) =>
    value.startsWith("references/") &&
    value.endsWith(".md") &&
    !/[\\\u0000-\u001f\u007f]/u.test(value) &&
    value.split("/").every((part) => part.length > 0 && !isRelativePathSegment(part))
      ? undefined
      : "must be a relative Markdown path under references/"
  )
)

const readSkillReference = Effect.fn("Skills.readReference")(function* (
  directory: string,
  resource: string
) {
  const safe = yield* Schema.decodeUnknownEffect(SkillReferencePathSchema)(resource).pipe(
    Effect.mapError((cause) =>
      skillError("content", "invalid", "Use a Markdown path under references/", cause)
    )
  )
  return yield* Effect.tryPromise({
    try: async () => {
      const target = join(directory, ...safe.split("/"))
      const status = await stat(target)
      if (!status.isFile() || status.size > MAX_REFERENCE_BYTES) {
        throw new Error(
          `Skill references must be Markdown files no larger than ${formatBytes(MAX_REFERENCE_BYTES)}; split larger references`
        )
      }
      const bytes = await readFile(target)
      if (bytes.byteLength > MAX_REFERENCE_BYTES)
        throw new Error(`Skill reference exceeds ${formatBytes(MAX_REFERENCE_BYTES)}`)
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    },
    catch: (cause) =>
      skillError("content", "invalid", "Skill reference is unavailable or invalid", cause)
  })
})

const storage = <A>(
  operation: SkillOperation,
  message: string,
  run: () => Promise<A>
): Effect.Effect<A, SkillError> =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      skillError(
        operation,
        isErrnoCode(cause, ERRNO.ENOENT)
          ? SKILL_ERROR_REASON.not_found
          : SKILL_ERROR_REASON.storage,
        message,
        cause
      )
  })

const storageUnavailable = (operation: SkillOperation): SkillError =>
  skillError(operation, "storage", "Skills storage is unavailable")

const requireDirectory = Effect.fn("Skills.requireDirectory")(function* (
  directory: string,
  operation: SkillOperation
) {
  const status = yield* storage(operation, "Skill directory is unavailable", () => stat(directory))
  if (!status.isDirectory())
    return yield* skillError(operation, "invalid", "Skill directory is invalid")
})

const loadRecord = Effect.fn("Skills.loadRecord")(function* (
  root: string,
  folder: string,
  operation: SkillOperation,
  folderIsName = true
) {
  yield* requireDirectory(root, operation)
  if (folderIsName) {
    yield* Schema.decodeUnknownEffect(SkillNameSchema)(folder).pipe(
      Effect.mapError((cause) => skillError(operation, "invalid", "Skill name is invalid", cause))
    )
  }
  const directory = join(root, folder)
  yield* requireDirectory(directory, operation)
  const identity = yield* storage(operation, "Skill directory is unavailable", () =>
    realpath(directory)
  )
  const filename = join(directory, SKILL_FILE)
  const status = yield* storage(operation, "Skill content is unavailable", () => stat(filename))
  if (!status.isFile() || status.size > MAX_SKILL_BYTES) {
    return yield* skillError(operation, "invalid", "Skill content is invalid")
  }
  const bytes = yield* storage(operation, "Skill content is unavailable", () => readFile(filename))
  const content = yield* Effect.try({
    try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    catch: (cause) => skillError(operation, "invalid", "Skill content is not valid UTF-8", cause)
  })
  const metadata = yield* parseSkillMetadata(content, folderIsName ? folder : null, operation)
  const isDisabled = yield* storage(operation, "Skill state is unavailable", () =>
    lstat(join(directory, DISABLED_FILE))
  ).pipe(
    Effect.flatMap((s) =>
      s.isFile() && !s.isSymbolicLink()
        ? Effect.succeed(true)
        : Effect.fail(skillError(operation, "invalid", "Skill state is invalid"))
    ),
    Effect.catch((error) =>
      error.reason === SKILL_ERROR_REASON.not_found ? Effect.succeed(false) : Effect.fail(error)
    )
  )
  return {
    skill: {
      name: metadata.name,
      description: metadata.description,
      version: declaredVersion(metadata.version),
      enabled: !isDisabled
    },
    content,
    directory,
    identity,
    root
  } satisfies SkillRecord
})

const BUILT_IN_GUIDANCE = [
  "Built-in Skills are part of the system; each carries the rules for one tool group.",
  "Before the first call to a tool group listed below, load its Skill with the `skill` tool. Other tool groups have no Skill; call their tools directly.",
  "Load a Skill only when its instructions are absent from context; reload after compaction if needed. Read linked references with skill(name, resource) only when relevant.",
  "A Skill marked (/name) can also be called by the user: if a user message contains that exact `/name`, load the Skill before answering and do what it is for."
].join("\n")

const LOCAL_GUIDANCE = [
  "Local Skills are installed by the user.",
  "Load one with the `skill` tool only when its description clearly matches the request.",
  "Do not load one for a direct operation unless its instructions add something beyond the available tool contracts.",
  "If a user message starts with an exact `/name` from this list, load that Skill before answering.",
  "Keep the user's message unchanged."
].join("\n")

const compactCatalog = (
  skills: ReadonlyArray<Skill>,
  options: SkillCatalogPromptOptions
): string | undefined => {
  const omit = options.omit ?? new Set<string>()
  const builtins = advertisedBuiltIns(options)
  const local = skills.filter(
    (skill) => skill.place.kind === SKILL_PLACE.local && skill.enabled && !omit.has(skill.name)
  )
  if (builtins.length === 0 && local.length === 0) return undefined
  const sections: Array<string> = []
  if (builtins.length > 0) {
    sections.push(
      [
        BUILT_IN_GUIDANCE,
        "",
        ...builtins.map(
          (skill) =>
            `- ${skill.name}${skill.userInvocable ? ` (/${skill.name})` : ""} (${skill.toolGroup}): ${JSON.stringify(skill.description)}`
        )
      ].join("\n")
    )
  }
  if (local.length > 0) sections.push(LOCAL_GUIDANCE)
  let output = renderPromptSection("Skills", sections.join("\n\n"))
  const lines = local.map((skill) => `- ${skill.name}: ${JSON.stringify(skill.description)}`)
  for (const [index, line] of lines.entries()) {
    const separator = index === 0 ? "\n\n" : "\n"
    if (output.length + line.length + separator.length > MAX_CATALOG_CHARS - 160) {
      const lookup = options.hasTool("skill_list")
        ? "Use skill_list to discover them, or load an exact known name directly."
        : "Load an exact known name directly."
      output += `\n\n${lines.length - index} more local Skills omitted. ${lookup}`
      break
    }
    output += `${separator}${line}`
  }
  return output
}

const listRoot = Effect.fn("Skills.listRoot")(function* (
  root: string,
  folderIsName: boolean,
  reported: Set<string>
) {
  const entries = yield* storage("list", "Skills storage is unavailable", () =>
    readdir(root, { withFileTypes: true })
  ).pipe(
    Effect.catch((error) =>
      error.reason === SKILL_ERROR_REASON.not_found ? Effect.succeed([]) : Effect.fail(error)
    )
  )
  const names = entries
    .filter(
      (entry) =>
        (entry.isDirectory() || entry.isSymbolicLink()) &&
        !entry.name.startsWith(".") &&
        !isBuiltInSkillName(entry.name)
    )
    .map((entry) => entry.name)
    .sort()
  const results = yield* Effect.forEach(
    names,
    (name) =>
      loadRecord(root, name, "list", folderIsName).pipe(
        Effect.map((record) => ({ record })),
        Effect.catch((error) => Effect.succeed({ skipped: `${name} (${error.message})` }))
      ),
    { concurrency: 8 }
  )
  const fresh = results.flatMap((result) =>
    "skipped" in result && !reported.has(`${root}/${result.skipped}`) ? [result.skipped] : []
  )
  for (const skipped of fresh) reported.add(`${root}/${skipped}`)
  if (fresh.length > 0) {
    yield* Effect.logWarning(
      `Skipped ${countOf(fresh.length, "unreadable Skill")} in ${root}: ${fresh.join(", ")}`
    )
  }
  return results.flatMap((result) => ("record" in result ? [result.record] : []))
})

const make = Effect.fn("Skills.make")(function* (
  roots: SkillRoots,
  marketplace: SkillMarketplaceSource
) {
  const primary = roots.primary
  if (primary !== null) {
    yield* storage("list", "Skills storage is unavailable", () =>
      mkdir(primary, { recursive: true })
    ).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Local Skills directory unavailable", { reason: error.reason })
      )
    )
  }
  const readable: ReadonlyArray<string> = primary === null ? roots.extra : [primary, ...roots.extra]
  const reported = new Set<string>()

  const records = Effect.fn("Skills.records")(function* () {
    const seenNames = new Set<string>()
    const seenIdentities = new Set<string>()
    const kept: Array<SkillRecord> = []
    for (const root of readable) {
      const found = yield* listRoot(root, root === primary, reported).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Skills root unavailable", { root, reason: error.reason }).pipe(
            Effect.as([] as ReadonlyArray<SkillRecord>)
          )
        )
      )
      for (const record of found) {
        if (seenNames.has(record.skill.name) || seenIdentities.has(record.identity)) continue
        seenNames.add(record.skill.name)
        seenIdentities.add(record.identity)
        kept.push(record)
      }
    }
    return kept
  })

  const located = (record: SkillRecord): Skill => ({
    ...record.skill,
    place: {
      kind: SKILL_PLACE.local,
      origin: record.root === primary ? "arden" : "shared",
      path: record.directory
    }
  })

  const list = Effect.fn("Skills.list")(function* () {
    return [...(yield* records()).map(located), ...BUILT_IN_LIST]
  })

  const findRecord = Effect.fn("Skills.findRecord")(function* (
    name: string,
    operation: SkillOperation
  ) {
    for (const root of readable) {
      if (root !== primary) {
        const shared = (yield* listRoot(root, false, reported)).find((r) => r.skill.name === name)
        if (shared !== undefined) return shared
        continue
      }
      const record = yield* loadRecord(root, name, operation).pipe(
        Effect.catch((error) =>
          error.reason === SKILL_ERROR_REASON.not_found ? Effect.succeed(null) : Effect.fail(error)
        )
      )
      if (record !== null) return record
    }
    return yield* skillError(operation, "not_found", `Skill ${name} was not found`)
  })

  const load = Effect.fn("Skills.load")(function* (name: string) {
    const builtin = builtInSkillByName(name)
    if (builtin !== undefined) return builtInLoaded(builtin)
    const record = yield* findRecord(name, "content")
    return {
      name: record.skill.name,
      description: record.skill.description,
      version: record.skill.version,
      content: record.content,
      directory: record.directory,
      builtin: false,
      enabled: record.skill.enabled
    } satisfies SkillLoadedContent
  })

  const create = Effect.fn("Skills.create")(function* (input: SkillCreateInput) {
    if (primary === null) return yield* storageUnavailable("create")
    yield* requireDirectory(primary, "create")
    const name = yield* Schema.decodeUnknownEffect(SkillNameSchema)(input.name).pipe(
      Effect.mapError((cause) => skillError("create", "invalid", "Skill name is invalid", cause))
    )
    if (isBuiltInSkillName(name)) return yield* reservedName("create", name)
    const description = yield* Schema.decodeUnknownEffect(SkillDescriptionSchema)(
      input.description.trim()
    ).pipe(
      Effect.mapError((cause) =>
        skillError("create", "invalid", "Skill description is invalid", cause)
      )
    )
    const version = yield* Schema.decodeUnknownEffect(SkillVersionSchema)(
      input.version ?? "1.0.0"
    ).pipe(
      Effect.mapError((cause) => skillError("create", "invalid", "Skill version is invalid", cause))
    )
    const body = input.body.trim()
    if (body === "") return yield* skillError("create", "invalid", "Skill body is required")
    const files = yield* Schema.decodeUnknownEffect(SkillResourceFilesSchema)(
      input.files ?? []
    ).pipe(
      Effect.mapError((cause) => skillError("create", "invalid", "Skill files are invalid", cause))
    )
    const skillContent = `---\n${stringify({ name, description, version }, { lineWidth: 0 }).trimEnd()}\n---\n\n${body}\n`
    if (Buffer.byteLength(skillContent, "utf8") > MAX_SKILL_BYTES) {
      return yield* skillError("create", "invalid", "Skill content is too large")
    }
    const target = join(primary, name)
    yield* Effect.tryPromise({
      try: async () => {
        await mkdir(target, { mode: 0o700 })
        try {
          for (const file of files) {
            const destination = join(target, ...file.path.split("/"))
            await mkdir(dirname(destination), { recursive: true })
            await writeFile(destination, file.content, {
              flag: "wx",
              mode: file.executable ? 0o700 : 0o600
            })
          }
          await writeFile(join(target, SKILL_FILE), skillContent, { flag: "wx", mode: 0o600 })
        } catch (cause) {
          await rm(target, { recursive: true, force: true }).catch(() => undefined)
          throw cause
        }
      },
      catch: (cause) => {
        const exists = isErrnoCode(cause, ERRNO.EEXIST) || isErrnoCode(cause, ERRNO.ENOTEMPTY)
        return skillError(
          "create",
          exists ? "invalid" : "storage",
          exists ? `Skill ${name} already exists` : "Skill could not be created",
          cause
        )
      }
    })
    return located(yield* loadRecord(primary, name, "create"))
  })

  const updateInstructions = Effect.fn("Skills.updateInstructions")(function* (
    loaded: SkillLoadedContent,
    input: SkillUpdateInput
  ) {
    if (loaded.builtin || loaded.directory === null)
      return yield* skillError("update", "invalid", "Built-in Skills cannot be updated")
    const bytes = Buffer.byteLength(input.content, "utf8")
    if (bytes > MAX_SKILL_BYTES)
      return yield* skillError("update", "invalid", "Skill content is too large")
    if (input.resource === undefined) {
      yield* parseSkillMetadata(input.content, loaded.name, "update")
    } else {
      yield* readSkillReference(loaded.directory, input.resource)
      if (bytes > MAX_REFERENCE_BYTES) {
        return yield* skillError(
          "update",
          "invalid",
          `Skill reference exceeds ${formatBytes(MAX_REFERENCE_BYTES)}`
        )
      }
    }
    const target = join(loaded.directory, input.resource ?? SKILL_FILE)
    return yield* Effect.tryPromise({
      try: () => atomicCompareAndSwap(target, input.content, input.expected_sha256),
      catch: (cause) =>
        skillError(
          "update",
          "invalid",
          "Skill changed or could not be updated; reload it before retrying",
          cause
        )
    })
  })

  return SkillCatalog.of({
    list,
    marketplacePopular: () =>
      list().pipe(
        Effect.flatMap((installed) =>
          marketplace.popular(new Set(installed.map((skill) => skill.name)))
        )
      ),
    marketplaceSearch: (query) =>
      list().pipe(
        Effect.flatMap((installed) =>
          marketplace.search(query, new Set(installed.map((skill) => skill.name)))
        )
      ),
    installMarketplace: (id) => {
      const name = splitMarketplaceSkillId(id)?.name ?? id
      if (isBuiltInSkillName(name)) return Effect.fail(reservedName("install", name))
      if (primary === null) return Effect.fail(storageUnavailable("install"))
      return requireDirectory(primary, "install").pipe(
        Effect.flatMap(() => marketplace.install(primary, id))
      )
    },
    content: (name) =>
      load(name).pipe(
        Effect.map(({ name: n, description, version, content }) => ({
          name: n,
          description,
          version,
          content
        }))
      ),
    load,
    reference: (name, resource) =>
      load(name).pipe(
        Effect.flatMap((loaded) =>
          loaded.enabled
            ? readSkillReference(loaded.directory ?? authoredSkillDirectory(loaded.name), resource)
            : Effect.fail(skillError("content", "not_found", "Skill is not enabled"))
        )
      ),
    create,
    update: (input) =>
      load(input.name).pipe(
        Effect.flatMap((loaded) => updateInstructions(loaded, input)),
        Effect.flatMap(() => load(input.name)),
        Effect.flatMap((loaded) => {
          if (input.resource === undefined) return Effect.succeed(loaded)
          if (loaded.directory === null)
            return Effect.fail(builtInUnchangeable("update", loaded.name))
          return readSkillReference(loaded.directory, input.resource).pipe(
            Effect.map((content) => ({ ...loaded, content }))
          )
        })
      ),
    setEnabled: Effect.fn("Skills.setEnabled")(function* (name: string, enabled: boolean) {
      if (isBuiltInSkillName(name)) return yield* builtInUnchangeable("set_enabled", name)
      const record = yield* findRecord(name, "set_enabled")
      if (record.skill.enabled === enabled) return { name, enabled } satisfies SkillToggleReceipt
      const marker = join(record.directory, DISABLED_FILE)
      yield* storage("set_enabled", "Skill state could not be changed", () =>
        enabled ? unlink(marker) : writeFile(marker, "", { flag: "wx" })
      )
      return { name, enabled } satisfies SkillToggleReceipt
    }),
    remove: Effect.fn("Skills.remove")(function* (name: string) {
      if (isBuiltInSkillName(name)) return yield* builtInUnchangeable("remove", name)
      const record = yield* findRecord(name, "remove")
      if (record.root !== primary) {
        return yield* skillError(
          "remove",
          "invalid",
          `Skill ${name} lives in ${record.root}, which Arden shares with other agents; remove it there`
        )
      }
      yield* storage("remove", "Skill could not be removed", () =>
        rm(record.directory, { recursive: true, force: false, maxRetries: 2 })
      )
      return { name, status: "removed" } satisfies SkillRemoveReceipt
    }),
    promptCatalog: (options) => list().pipe(Effect.map((skills) => compactCatalog(skills, options)))
  })
})

export class SkillCatalog extends Context.Service<
  SkillCatalog,
  {
    readonly list: () => Effect.Effect<ReadonlyArray<Skill>, SkillError>
    readonly marketplacePopular: () => Effect.Effect<ReadonlyArray<MarketplaceSkill>, SkillError>
    readonly marketplaceSearch: (
      query: string
    ) => Effect.Effect<ReadonlyArray<MarketplaceSkill>, SkillError>
    readonly installMarketplace: (id: string) => Effect.Effect<SkillInstallReceipt, SkillError>
    readonly content: (name: string) => Effect.Effect<SkillContent, SkillError>
    readonly load: (name: string) => Effect.Effect<SkillLoadedContent, SkillError>
    readonly update: (input: SkillUpdateInput) => Effect.Effect<SkillLoadedContent, SkillError>
    readonly reference: (name: string, resource: string) => Effect.Effect<string, SkillError>
    readonly create: (input: SkillCreateInput) => Effect.Effect<Skill, SkillError>
    readonly setEnabled: (
      name: string,
      enabled: boolean
    ) => Effect.Effect<SkillToggleReceipt, SkillError>
    readonly remove: (name: string) => Effect.Effect<SkillRemoveReceipt, SkillError>
    readonly promptCatalog: (
      options: SkillCatalogPromptOptions
    ) => Effect.Effect<string | undefined, SkillError>
  }
>()("@arden-hq/server/skills/SkillCatalog") {}

export interface SkillCatalogLayerOptions {
  readonly extraRoots?: ReadonlyArray<string>
  readonly marketplace?: SkillMarketplaceOptions
}

export const skillCatalogLayer = (
  root: string | null,
  options: SkillCatalogLayerOptions = {}
): Layer.Layer<SkillCatalog, SkillError> =>
  Layer.effect(
    SkillCatalog,
    make(
      { primary: root, extra: options.extraRoots ?? [] },
      makeSkillMarketplace(options.marketplace)
    )
  )
