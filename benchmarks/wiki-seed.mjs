import { randomUUID } from "node:crypto"
import { mkdir, readdir, readFile } from "node:fs/promises"
import { basename, join, posix, relative } from "node:path"
import { Context, Effect, Exit, Layer, Scope } from "effect"
import {
  ManagedFileRepository,
  managedFileRepositoryNodeLayer
} from "../libs/revisions/dist/effect/index.js"
import { GLOBAL_WIKI_LOCATION_AUTHORITY } from "../apps/server/dist/wiki/authority.js"
import { isCodeOwnedPage } from "../apps/server/dist/wiki/code-owned-pages.js"
import { commitWiki, createPage } from "../apps/server/dist/wiki/commit.js"
import { formatActivePage, isReadme, parseWikiPage } from "../apps/server/dist/wiki/page.js"

const collectMarkdownFiles = async (root, current = root) => {
  const entries = await readdir(current, { withFileTypes: true })
  const found = []
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue
    const full = join(current, entry.name)
    if (entry.isDirectory()) found.push(...(await collectMarkdownFiles(root, full)))
    else if (entry.isFile() && entry.name.endsWith(".md")) {
      const rel = relative(root, full).split("\\").join("/")
      found.push({ full, rel })
    }
  }
  return found
}

const sortWikiEntries = (entries) =>
  [...entries].sort((left, right) => {
    const leftDepth = left.rel.split("/").length
    const rightDepth = right.rel.split("/").length
    if (leftDepth !== rightDepth) return leftDepth - rightDepth
    const leftReadme = isReadme(left.rel) ? 0 : 1
    const rightReadme = isReadme(right.rel) ? 0 : 1
    if (leftReadme !== rightReadme) return leftReadme - rightReadme
    return left.rel.localeCompare(right.rel)
  })

const titleFromPath = (rel) => {
  if (isReadme(rel)) {
    const dir = posix.dirname(rel)
    return dir === "." ? "Memory" : basename(dir)
  }
  return basename(rel, ".md")
}

export async function seedWiki({ stateRoot, sourceDir }) {
  const files = sortWikiEntries(await collectMarkdownFiles(sourceDir))
  if (files.length === 0) return []
  const workingRoot = join(stateRoot, "memory", "wiki", "pages")
  const historyRoot = join(stateRoot, "memory", "wiki", ".wiki-history")
  await mkdir(workingRoot, { recursive: true, mode: 0o700 })
  const scope = Effect.runSync(Scope.make())
  try {
    const repository = await Effect.runPromise(
      Layer.buildWithScope(
        managedFileRepositoryNodeLayer({ workingRoot, historyRoot }),
        scope
      ).pipe(Effect.map(Context.get(ManagedFileRepository)))
    )
    const writes = []
    const seeded = []
    const usedIds = new Set()
    const hasRootReadme = files.some((entry) => entry.rel.toLowerCase() === "readme.md")
    if (!hasRootReadme) {
      const pageId = randomUUID()
      usedIds.add(pageId)
      writes.push(
        createPage(
          pageId,
          "README.md",
          formatActivePage({ pageId, title: "Memory", body: "# Memory\n" })
        )
      )
      seeded.push({ path: "README.md", pageId, synthetic: true })
    }
    for (const entry of files) {
      if (isCodeOwnedPage(entry.rel)) continue
      const raw = await readFile(entry.full, "utf8")
      const parsed = await Effect.runPromise(Effect.option(parseWikiPage(raw)))
      let pageId
      let content
      if (parsed._tag === "Some" && !usedIds.has(parsed.value.pageId)) {
        pageId = parsed.value.pageId
        content = parsed.value.content
      } else {
        pageId = randomUUID()
        content = formatActivePage({
          pageId,
          title: titleFromPath(entry.rel),
          body: raw
        })
      }
      usedIds.add(pageId)
      writes.push(createPage(pageId, entry.rel, content))
      seeded.push({ path: entry.rel, pageId, synthetic: false })
    }
    const point = {
      repository,
      spaces: {
        activeBindings: () => Effect.succeed([]),
        get: () => Effect.succeed(null)
      }
    }
    await Effect.runPromise(
      commitWiki(
        point,
        {
          actor: "system",
          origin: { kind: "system", name: "wiki.seed" },
          authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
          reason: "Seed benchmark Memory wiki",
          expectedRevision: null
        },
        writes
      )
    )
    return seeded
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void))
  }
}
