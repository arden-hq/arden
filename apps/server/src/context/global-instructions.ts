import { WIKI_PAGE_LIFECYCLE } from "@arden-hq/protocol/wiki"
import { Effect, Layer } from "effect"
import { readFile, rm } from "node:fs/promises"
import { dirname } from "node:path"
import { isErrnoCode } from "../fs/private-store.js"
import { PROMPTS } from "../prompts/catalog.js"
import { renderPromptSection } from "../prompts/format.js"
import { isRulesPage } from "../wiki/code-owned-pages.js"
import { Wiki } from "../wiki/service.js"
import type { PageRecord, Snapshot } from "../wiki/snapshot.js"
import {
  renderInstructionSource,
  type LocalInstructionManifestEntry
} from "./local-instructions.js"

export const rulesPage = (snapshot: Snapshot): PageRecord | undefined =>
  snapshot.wholeSet.find(
    (record) =>
      isRulesPage(record.resource.path) && record.page.lifecycle === WIKI_PAGE_LIFECYCLE.active
  )

const readRulesFile = async (file: string): Promise<string | undefined> => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(await readFile(file))
  } catch (cause) {
    if (isErrnoCode(cause, "ENOENT")) return undefined
    throw cause
  }
}

export const rulesMoveLayer = (file: string): Layer.Layer<never, never, Wiki> =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const wiki = yield* Wiki
      const page = rulesPage(yield* wiki.snapshot())
      const content = yield* Effect.tryPromise(() => readRulesFile(file))
      if (page === undefined) yield* wiki.createRulesPage(content ?? "")
      else if (page.page.body !== content) return
      if (content !== undefined) yield* Effect.tryPromise(() => rm(file))
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("The standing rules could not be moved into Memory", { cause })
      )
    )
  )

export type GlobalInstructionsLoad =
  | { readonly kind: "read"; readonly page: PageRecord }
  | { readonly kind: "failed"; readonly error: unknown }

export type GlobalInstructionSnapshot =
  | {
      readonly kind: "loaded"
      readonly content: string
      readonly sources: ReadonlyArray<LocalInstructionManifestEntry>
    }
  | {
      readonly kind: "failed"
      readonly error: unknown
      readonly sources: ReadonlyArray<LocalInstructionManifestEntry>
    }

export const loadForRun = (wiki: Wiki["Service"]): Effect.Effect<GlobalInstructionsLoad> =>
  wiki.snapshot().pipe(
    Effect.map(rulesPage),
    Effect.flatMap((page) =>
      page === undefined
        ? Effect.fail("The rules file was not moved into Memory")
        : Effect.succeed({ kind: "read", page } as const)
    ),
    Effect.catch((error) => Effect.succeed({ kind: "failed", error } as const))
  )

const rulesText = (load: GlobalInstructionsLoad): string | undefined => {
  if (load.kind === "failed") return undefined
  const rules = load.page.page.body.trim()
  return rules === "" ? undefined : rules
}

const globalInstructionManifest = (
  file: string,
  load: GlobalInstructionsLoad
): ReadonlyArray<LocalInstructionManifestEntry> => {
  const dir = dirname(file)
  const rules = rulesText(load)
  let status: "unreadable" | "empty" | "loaded" = "loaded"
  if (load.kind === "failed") status = "unreadable"
  else if (rules === undefined) status = "empty"
  return [
    {
      root: dir,
      path: file,
      scope: dir,
      status,
      digest: status === "loaded" && load.kind === "read" ? load.page.resource.versionId : null
    }
  ]
}

export const globalInstructionSnapshot = (
  assistantName: string,
  file: string,
  load: GlobalInstructionsLoad
): GlobalInstructionSnapshot => {
  const sources = globalInstructionManifest(file, load)
  if (load.kind === "failed") {
    return { kind: "failed", error: load.error, sources }
  }
  const rules = rulesText(load)
  const content =
    rules === undefined
      ? ""
      : renderPromptSection(
          "Global instructions",
          [
            PROMPTS.globalInstructions({ assistant_name: JSON.stringify(assistantName) }),
            renderInstructionSource(file, "loaded", rules)
          ].join("\n\n")
        )
  return { kind: "loaded", content, sources }
}
