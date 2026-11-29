import { isWithin } from "@arden-hq/std/paths"
import { Effect } from "effect"
import { posix } from "node:path"

import type {
  FreeSpacePage,
  SpaceBindingRow,
  SpacePageBinding,
  SpaceStore,
  SpaceStoreError
} from "../persistence/spaces/store.js"
import { canonicalWikiPath, isReadme } from "./page.js"
import { activeRunPages, type RunPage } from "./snapshot.js"

const spaceFolder = (pagePath: string): string => {
  if (isReadme(pagePath)) return posix.dirname(pagePath)
  return pagePath.toLowerCase().endsWith(".md") ? pagePath.slice(0, -3) : pagePath
}

export const spaceOwnsPath = (pagePath: string, path: string): boolean => {
  const boundary = canonicalWikiPath(pagePath)?.toLowerCase()
  const target = canonicalWikiPath(path)?.toLowerCase()
  return (
    boundary !== undefined &&
    target !== undefined &&
    (target === boundary || isWithin(`/${spaceFolder(boundary)}`, `/${target}`))
  )
}

export type SpaceBinding =
  | {
      readonly kind: "bound"
      readonly space_id: string
      readonly page_id: string
      readonly page_path: string
    }
  | { readonly kind: "half_made"; readonly space_id: string; readonly row: SpaceBindingRow }

export const spaceBinding = (row: SpaceBindingRow): SpaceBinding =>
  row.page_id !== null && row.page_path !== null && canonicalWikiPath(row.page_path) !== undefined
    ? { kind: "bound", space_id: row.space_id, page_id: row.page_id, page_path: row.page_path }
    : { kind: "half_made", space_id: row.space_id, row }

export const bindingOwnsPath = (binding: SpaceBinding, path: string): boolean =>
  binding.kind === "half_made" || spaceOwnsPath(binding.page_path, path)

export const heldByAnother = (
  others: ReadonlyArray<SpaceBinding>,
  pageId: string,
  pagePath: string
): boolean =>
  others.some(
    (other) =>
      bindingOwnsPath(other, pagePath) ||
      (other.kind === "bound" &&
        (other.page_id === pageId || spaceOwnsPath(pagePath, other.page_path)))
  )

export const freeSpacePage = (
  others: ReadonlyArray<SpaceBinding>,
  page: SpacePageBinding
): FreeSpacePage | undefined =>
  heldByAnother(others, page.pageId, page.pagePath) ? undefined : (page as FreeSpacePage)

const isBoundPage = (
  bindings: ReadonlyArray<SpaceBinding>,
  pageId: string,
  path: string
): boolean =>
  bindings.some((b) =>
    b.kind === "bound"
      ? b.page_id === pageId || b.page_path === path
      : b.row.page_id === pageId || b.row.page_path === path
  )

type ActiveBindings = Pick<SpaceStore["Service"], "activeBindings">

export const activeSpaceBindings = (
  spaces: ActiveBindings
): Effect.Effect<SpaceBinding[], SpaceStoreError> =>
  spaces.activeBindings().pipe(Effect.map((rows) => rows.map(spaceBinding)))

export const spaceOwnsWikiPath = (
  spaces: ActiveBindings,
  path: string
): Effect.Effect<boolean, SpaceStoreError> =>
  activeSpaceBindings(spaces).pipe(Effect.map((all) => all.some((b) => bindingOwnsPath(b, path))))

export const isSpacePage = (
  spaces: ActiveBindings,
  pageId: string,
  path: string
): Effect.Effect<boolean, SpaceStoreError> =>
  activeSpaceBindings(spaces).pipe(Effect.map((all) => isBoundPage(all, pageId, path)))

export const spacePageCheck = (
  spaces: ActiveBindings
): Effect.Effect<(pageId: string, path: string) => Effect.Effect<boolean, SpaceStoreError>> =>
  Effect.cached(Effect.suspend(() => activeSpaceBindings(spaces))).pipe(
    Effect.map(
      (bindings) => (pageId: string, path: string) =>
        bindings.pipe(Effect.map((all) => isBoundPage(all, pageId, path)))
    )
  )

export const spacePageList = (
  pages: ReadonlyArray<RunPage>,
  space: SpacePageBinding
): { readonly root: string; readonly pages: ReadonlyArray<RunPage> } => ({
  root: spaceFolder(space.pagePath),
  pages: activeRunPages(pages).filter(
    (r) => r.page.pageId !== space.pageId && spaceOwnsPath(space.pagePath, r.resource.path)
  )
})

export const SPACE_PAGE_PLAN = { keep: "keep", rebind: "rebind", create: "create" } as const
export type SpacePagePlan =
  | {
      readonly kind: typeof SPACE_PAGE_PLAN.keep | typeof SPACE_PAGE_PLAN.rebind
      readonly page: FreeSpacePage
    }
  | { readonly kind: typeof SPACE_PAGE_PLAN.create }

export const planSpacePage = (
  pages: ReadonlyArray<RunPage>,
  space: SpaceBindingRow,
  others: ReadonlyArray<SpaceBinding>
): SpacePagePlan => {
  const record =
    space.page_id === null
      ? undefined
      : activeRunPages(pages).find((p) => p.page.pageId === space.page_id)
  if (record === undefined || canonicalWikiPath(record.resource.path) === undefined)
    return { kind: "create" }
  const page = freeSpacePage(others, { pageId: record.page.pageId, pagePath: record.resource.path })
  if (page === undefined) return { kind: "create" }
  return { kind: record.resource.path === space.page_path ? "keep" : "rebind", page }
}
