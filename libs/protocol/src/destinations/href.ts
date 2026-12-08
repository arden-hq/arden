import {
  APP_SETTINGS_TAB_LABELS,
  isAppSettingsTab,
  isAppSettingsTarget,
  resolveSettingsTab,
  resolveSettingsTarget,
  settingsTargetMeta,
  type AppSettingsTabId,
  type AppSettingsTargetId
} from "../common/settings-targets.js"

export { isAppSettingsTab, isAppSettingsTarget, resolveSettingsTab, resolveSettingsTarget }

export const APP_DESTINATION_REF_KIND = {
  task: "task",
  space: "space",
  session: "session",
  automation: "automation",
  memory: "memory",
  settings: "settings",
  home: "home",
  taskFile: "task_file"
} as const

type Kinds = typeof APP_DESTINATION_REF_KIND

export type SpaceTarget = { readonly space_id: string } | { readonly space_ref: string }
export type TaskTarget = { readonly item_id: string } | { readonly task_ref: string }

export type AppDestinationRef =
  | { readonly kind: Kinds["home"] }
  | ({ readonly kind: Kinds["space"] } & SpaceTarget)
  | { readonly kind: Kinds["automation"]; readonly automation_ref: string | null }
  | ({ readonly kind: Kinds["task"] } & TaskTarget)
  | ({
      readonly kind: Kinds["taskFile"]
      readonly attachment_id: number
    } & TaskTarget)
  | {
      readonly kind: Kinds["session"]
      readonly session_ref: string
    }
  | {
      readonly kind: Kinds["session"]
      readonly session_ref: string
      readonly turn_id: string | null
    }
  | { readonly kind: Kinds["memory"]; readonly path: string | null }
  | {
      readonly kind: Kinds["settings"]
      readonly tab: AppSettingsTabId | null
    }
  | {
      readonly kind: Kinds["settings"]
      readonly tab: AppSettingsTabId
      readonly target: AppSettingsTargetId
    }

const SCHEME = "arden:"
export const LEGACY_APP_DESTINATION_WORK = "work"
const TASK_FILE_SEGMENT = "file"
const LEGACY_TASK_ID_PREFIX = "work:"
const LEGACY_SPACE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const spaceTargetOf = (address: string): SpaceTarget =>
  LEGACY_SPACE_ID.test(address) ? { space_id: address } : { space_ref: address }

export const taskTargetOf = (address: string): TaskTarget =>
  address.startsWith(LEGACY_TASK_ID_PREFIX) ? { item_id: address } : { task_ref: address }

export const spaceTargetAddress = (target: SpaceTarget): string =>
  "space_ref" in target ? target.space_ref : target.space_id

export const taskTargetAddress = (target: TaskTarget): string =>
  "task_ref" in target ? target.task_ref : target.item_id

export const safeEncodeURIComponent = (part: string): string => {
  try {
    return encodeURIComponent(part)
  } catch {
    return encodeURIComponent(
      [...part]
        .map((ch) => {
          const code = ch.charCodeAt(0)
          return ch.length === 1 && code >= 0xd800 && code <= 0xdfff ? "\uFFFD" : ch
        })
        .join("")
    )
  }
}

const encodePart = (part: string): string =>
  safeEncodeURIComponent(part).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`)

const optionalPart = (kind: string, part: string | undefined): string =>
  part === undefined ? `${SCHEME}${kind}` : `${SCHEME}${kind}/${encodePart(part)}`

export const appDestinationHref = (destination: AppDestinationRef): string => {
  switch (destination.kind) {
    case APP_DESTINATION_REF_KIND.home:
      return `${SCHEME}home`
    case APP_DESTINATION_REF_KIND.space:
      return `${SCHEME}space/${encodePart(spaceTargetAddress(destination))}`
    case APP_DESTINATION_REF_KIND.automation:
      return optionalPart("automation", destination.automation_ref ?? undefined)
    case APP_DESTINATION_REF_KIND.task:
      return `${SCHEME}task/${encodePart(taskTargetAddress(destination))}`
    case APP_DESTINATION_REF_KIND.taskFile:
      return `${SCHEME}task/${encodePart(taskTargetAddress(destination))}/file/${destination.attachment_id}`
    case APP_DESTINATION_REF_KIND.session:
      return !("turn_id" in destination) || destination.turn_id === null
        ? `${SCHEME}session/${encodePart(destination.session_ref)}`
        : `${SCHEME}session/${encodePart(destination.session_ref)}/${encodePart(destination.turn_id)}`
    case APP_DESTINATION_REF_KIND.memory:
      return optionalPart("memory", destination.path ?? undefined)
    case APP_DESTINATION_REF_KIND.settings: {
      if ("target" in destination) {
        const meta = settingsTargetMeta(destination.target)
        return `${SCHEME}settings/${encodePart(meta.tab)}/${encodePart(meta.id)}`
      }
      return optionalPart("settings", destination.tab ?? undefined)
    }
  }
}

export const isAppDestinationHref = (href: string | undefined): boolean =>
  href !== undefined && href.startsWith(SCHEME)

export const appDestinationBody = (href: string): string =>
  href.startsWith(SCHEME) ? href.slice(SCHEME.length) : href

export const parseAppDestinationHref = (href: string | undefined): AppDestinationRef | null => {
  if (!href || !href.startsWith(SCHEME)) return null
  const body = href.slice(SCHEME.length)
  if (body === APP_DESTINATION_REF_KIND.home) return { kind: "home" }
  if (body === APP_DESTINATION_REF_KIND.automation)
    return { kind: "automation", automation_ref: null }
  if (body === LEGACY_APP_DESTINATION_WORK) return { kind: "home" }
  if (body === APP_DESTINATION_REF_KIND.memory) return { kind: "memory", path: null }
  if (body === APP_DESTINATION_REF_KIND.settings) return { kind: "settings", tab: null }

  const separator = body.indexOf("/")
  if (separator <= 0) return null
  const kind = body.slice(0, separator)
  let rest: string
  try {
    if (kind === APP_DESTINATION_REF_KIND.session) {
      const [ref, turn, ...extra] = body.slice(separator + 1).split("/")
      if (!ref || turn === "" || extra.length > 0) return null
      const session_ref = decodeURIComponent(ref)
      return turn === undefined
        ? { kind: "session", session_ref }
        : { kind: "session", session_ref, turn_id: decodeURIComponent(turn) }
    }
    if (kind === APP_DESTINATION_REF_KIND.task && body.indexOf("/", separator + 1) >= 0) {
      const [ref, word, id, ...extra] = body.slice(separator + 1).split("/")
      if (
        !ref ||
        word !== TASK_FILE_SEGMENT ||
        !id ||
        !/^[1-9]\d{0,15}$/.test(id) ||
        extra.length > 0
      )
        return null
      return {
        kind: "task_file",
        ...taskTargetOf(decodeURIComponent(ref)),
        attachment_id: Number(id)
      }
    }
    if (kind === APP_DESTINATION_REF_KIND.settings) {
      const [first, second, ...extra] = body.slice(separator + 1).split("/")
      if (!first || second === "" || extra.length > 0) return null
      const decodedFirst = decodeURIComponent(first)
      if (second === undefined) {
        const tab = resolveSettingsTab(decodedFirst)
        if (tab !== null) return { kind: "settings", tab }
        const target = resolveSettingsTarget(decodedFirst)
        return target === null ? null : { kind: "settings", tab: target.tab, target: target.id }
      }
      if (resolveSettingsTab(decodedFirst) === null) return null
      const target = resolveSettingsTarget(decodeURIComponent(second))
      return target === null ? null : { kind: "settings", tab: target.tab, target: target.id }
    }
    rest = decodeURIComponent(body.slice(separator + 1))
  } catch {
    return null
  }
  if (rest.length === 0) return null

  switch (kind) {
    case APP_DESTINATION_REF_KIND.space:
      return { kind: "space", ...spaceTargetOf(rest) }
    case APP_DESTINATION_REF_KIND.automation:
      return { kind: "automation", automation_ref: rest }
    case LEGACY_APP_DESTINATION_WORK:
    case APP_DESTINATION_REF_KIND.task:
      return { kind: "task", ...taskTargetOf(rest) }
    case APP_DESTINATION_REF_KIND.memory:
      return { kind: "memory", path: rest }
    default:
      return null
  }
}

export const defaultDestinationLabel = (destination: AppDestinationRef): string => {
  switch (destination.kind) {
    case APP_DESTINATION_REF_KIND.session:
      return "Chat"
    case APP_DESTINATION_REF_KIND.task:
      return "Task"
    case APP_DESTINATION_REF_KIND.taskFile:
      return "Task file"
    case APP_DESTINATION_REF_KIND.space:
      return "Space"
    case APP_DESTINATION_REF_KIND.automation:
      return "Automation"
    case APP_DESTINATION_REF_KIND.home:
      return "Home"
    case APP_DESTINATION_REF_KIND.settings:
      if ("target" in destination) return settingsTargetMeta(destination.target).label
      return destination.tab ? `${APP_SETTINGS_TAB_LABELS[destination.tab]} settings` : "Settings"
    case APP_DESTINATION_REF_KIND.memory: {
      if (!destination.path) return "Memory"
      const leaf = destination.path.split("/").at(-1) ?? destination.path
      const stem = leaf.replace(/\.md$/iu, "").replace(/[-_]+/gu, " ").trim()
      return stem.length > 0 ? stem : "Memory"
    }
  }
}

export const GENERIC_DESTINATION_LABELS: ReadonlySet<string> = new Set([
  "chat",
  "task",
  "task file",
  "space",
  "automation",
  "memory",
  "untitled",
  "untitled chat"
])

export const escapeMarkdownLinkLabel = (label: string): string =>
  label.replace(/\s+/gu, " ").trim().replace(/\[/gu, "(").replace(/\]/gu, ")")

export const formatMarkdownLink = (label: string, href: string): string =>
  `[${escapeMarkdownLinkLabel(label)}](${href})`

const WIKILINK_RESERVED = /[[\]|#\r\n]/u

export const formatMemoryWikilink = (path: string, title?: string): string => {
  const stem = path.replace(/\.md$/iu, "").trim()
  const cleanTitle = title?.replace(/\s+/gu, " ").trim()
  if (
    stem.length === 0 ||
    WIKILINK_RESERVED.test(stem) ||
    (cleanTitle !== undefined && WIKILINK_RESERVED.test(cleanTitle))
  ) {
    const label =
      cleanTitle !== undefined && cleanTitle.length > 0
        ? cleanTitle
        : defaultDestinationLabel({ kind: "memory", path })
    const href = `arden:memory/${path.split("/").map(safeEncodeURIComponent).join("/")}`
    return formatMarkdownLink(label, href)
  }
  const leaf = stem.split("/").at(-1) ?? stem
  if (
    cleanTitle !== undefined &&
    cleanTitle.length > 0 &&
    cleanTitle.toLowerCase() !== leaf.toLowerCase() &&
    cleanTitle.toLowerCase() !== stem.toLowerCase()
  ) {
    return `[[${stem}|${cleanTitle}]]`
  }
  return `[[${stem}]]`
}
