import { CHANGE_ENTRY_PLACE_MAX, CHANGE_ENTRY_TITLE_MAX } from "@arden-hq/protocol/effect/chat"
import { DECISION_WORD } from "@arden-hq/protocol/permissions"
import { listWords, quoted } from "@arden-hq/std/count"
import { isWithin } from "@arden-hq/std/paths"
import { clipLine } from "@arden-hq/std/text"
import path from "node:path"

import {
  BROWSER_ACT_ACTION,
  BROWSER_OPERATION,
  BROWSER_POINTER_ACTION,
  SITE_PERMISSION_ANSWER,
  type BrowserRequest
} from "../browser/service.js"
import { bundleName } from "../computer/contract.js"
import type { EffectTarget } from "../execution/tool-effect.js"

const folderWords = (cwd: string, home: string): string => {
  const short = isWithin(home, cwd) ? path.join("~", path.relative(home, cwd)) : cwd
  return short.length <= 80 ? short : `…${short.slice(short.length - 79)}`
}

const LEADING_ASSIGNMENTS =
  /^(?:[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"(?:[^"\\]|\\.)*"|[^\s'"]+)*\s+)+/u
const HEREDOC = /(?:\s+-)?\s*(?<!<)<<(?!<)(-)?\s*['"]?([A-Za-z_][A-Za-z0-9_]*)['"]?/u

const commandWords = (command: string): string => {
  const lines: string[] = []
  let delimiter: { readonly tag: string; readonly tabs: boolean } | undefined
  for (const line of command.split("\n")) {
    if (delimiter !== undefined) {
      if ((delimiter.tabs ? line.replace(/^\t+/u, "") : line).trimEnd() === delimiter.tag)
        delimiter = undefined
      continue
    }
    const heredoc = HEREDOC.exec(line)
    if (heredoc === null) {
      lines.push(line)
      continue
    }
    delimiter = { tag: heredoc[2] ?? "", tabs: heredoc[1] !== undefined }
    lines.push(line.replace(HEREDOC, " script"))
  }
  const words = lines.join(" ").trim()
  const bare = words.replace(LEADING_ASSIGNMENTS, "")
  return bare === "" ? words : bare
}

export const commandTarget = (input: {
  readonly toolCallId: string
  readonly command: string
  readonly cwd: string
  readonly home: string
}): EffectTarget => {
  const place = folderWords(input.cwd, input.home)
  const folder = ` (in ${place})`
  return {
    source: "command",
    objectId: input.toolCallId,
    title: `${clipLine(commandWords(input.command), CHANGE_ENTRY_TITLE_MAX - folder.length)}${folder}`,
    place
  }
}

type BrowserOperation = BrowserRequest["operation"]

export interface BrowserElement {
  readonly role: string
  readonly name: string
}

export const hostOf = (url: string): string | undefined => {
  if (!URL.canParse(url)) return undefined
  return new URL(url).host || undefined
}

const withoutQuery = (url: string): string => url.replace(/[?#].*$/su, "")

const pageWords = (url: string): string => {
  if (!URL.canParse(url)) return clipLine(withoutQuery(url), 200)
  const page = new URL(url)
  return page.host === ""
    ? clipLine(withoutQuery(url), 200)
    : clipLine(`${page.host}${page.pathname.replace(/^\/$/u, "")}`, 200)
}

export const pageLink = (url: string): string | undefined => {
  if (!/^https?:\/\//iu.test(url) || !URL.canParse(url)) return undefined
  const page = new URL(url)
  return `${page.origin}${page.pathname}`
}

const elementWords = (element: BrowserElement | undefined, fallback: string): string => {
  if (element === undefined) return fallback
  if (element.name.trim() !== "") return quoted(element.name, 80)
  return element.role.trim() === "" ? fallback : `a ${clipLine(element.role, 40)}`
}

const NAMED_KEYS = new Set(
  "Enter Tab Escape Backspace Delete Insert Space Home End PageUp PageDown ArrowUp ArrowDown ArrowLeft ArrowRight Control Shift Alt Meta ControlOrMeta".split(
    " "
  )
)

const isKey = (key: string): boolean =>
  key.length === 1 || /^F(?:[1-9]|1[0-9]|2[0-4])$/u.test(key) || NAMED_KEYS.has(key)

const actWords = (
  operation: Extract<BrowserOperation, { readonly type: typeof BROWSER_OPERATION.act }>,
  element: BrowserElement | undefined
): string => {
  const what = elementWords(element, "an element")
  switch (operation.action) {
    case BROWSER_ACT_ACTION.click:
      return `Clicked ${what}`
    case BROWSER_ACT_ACTION.dblclick:
      return `Double-clicked ${what}`
    case BROWSER_ACT_ACTION.hover:
      return `Pointed at ${what}`
    case BROWSER_ACT_ACTION.focus:
      return `Focused ${what}`
    case BROWSER_ACT_ACTION.fill:
    case BROWSER_ACT_ACTION.type:
      return `Typed in ${element === undefined || element.name.trim() === "" ? "a field" : quoted(element.name, 80)}`
    case BROWSER_ACT_ACTION.select:
      return `Chose an option in ${elementWords(element, "a list")}`
    case BROWSER_ACT_ACTION.check:
      return `Ticked ${what}`
    case BROWSER_ACT_ACTION.uncheck:
      return `Unticked ${what}`
    case BROWSER_ACT_ACTION.press:
      return `Pressed ${operation.value !== undefined && operation.value.split("+").every(isKey) ? operation.value : "a key"}`
    case BROWSER_ACT_ACTION.scroll:
      return `Scrolled ${operation.direction ?? "down"}`
  }
}

const onSite = (origin: string): string => {
  const host = hostOf(origin)
  return host === undefined ? "" : ` on ${host}`
}

export const browserTarget = (
  operation: BrowserOperation,
  element?: BrowserElement
): EffectTarget | undefined => {
  let words: string | undefined
  let host: string | undefined
  let link: string | undefined
  switch (operation.type) {
    case BROWSER_OPERATION.open:
      words = `Opened ${pageWords(operation.url)}`
      host = hostOf(operation.url)
      link = pageLink(operation.url)
      break
    case BROWSER_OPERATION.close:
      words = "Closed tab"
      break
    case BROWSER_OPERATION.act:
      words = `${actWords(operation, element)}${onSite(operation.origin)}`
      host = hostOf(operation.origin)
      break
    case BROWSER_OPERATION.steps:
      words = `Ran ${operation.steps.length === 1 ? "1 step" : `${operation.steps.length} steps`}${onSite(operation.origin)}`
      host = hostOf(operation.origin)
      break
    case BROWSER_OPERATION.pointer:
      words = `${operation.action === BROWSER_POINTER_ACTION.click ? "Clicked" : "Dragged"}${onSite(operation.origin)}`
      host = hostOf(operation.origin)
      break
    case BROWSER_OPERATION.upload: {
      const [only] = operation.files
      const what =
        operation.files.length === 1 && only !== undefined
          ? clipLine(only.slice(only.lastIndexOf("/") + 1), 80)
          : `${operation.files.length} files`
      host = hostOf(operation.origin)
      words = `Uploaded ${what}${host === undefined ? "" : ` to ${host}`}`
      break
    }
    case BROWSER_OPERATION.permission: {
      const what = listWords(operation.permissions)
      host = hostOf(operation.origin)
      let label: string
      if (operation.answer === SITE_PERMISSION_ANSWER.once)
        label = `${DECISION_WORD.allowed} ${what} once`
      else if (operation.answer === SITE_PERMISSION_ANSWER.always)
        label = `${DECISION_WORD.allowed} ${what}`
      else label = `${DECISION_WORD.denied} ${what}`
      words = `${label}${onSite(operation.origin)}`
      break
    }
    case BROWSER_OPERATION.tabs:
    case BROWSER_OPERATION.snapshot:
    case BROWSER_OPERATION.screenshot:
    case BROWSER_OPERATION.target:
    case BROWSER_OPERATION.wait:
    case BROWSER_OPERATION.site_secrets:
    case BROWSER_OPERATION.card_checkout:
    case BROWSER_OPERATION.card_frame:
      return undefined
  }
  const objectId =
    operation.type === BROWSER_OPERATION.open && operation.tabRef === undefined
      ? `site:${hostOf(operation.url) ?? withoutQuery(operation.url).slice(0, 200)}`
      : `tab:${"tabRef" in operation ? operation.tabRef : ""}`
  return {
    source: "browser",
    objectId,
    title: clipLine(words, CHANGE_ENTRY_TITLE_MAX),
    ...(host === undefined ? {} : { place: host }),
    ...(link === undefined ? {} : { href: link })
  }
}

export const appTarget = (input: {
  readonly objectId: string
  readonly title: string
  readonly place?: string
}): { place?: string; source: string; objectId: string; title: string } =>
  ({
    source: "app",
    objectId: input.objectId,
    title: clipLine(input.title, CHANGE_ENTRY_TITLE_MAX),
    ...(input.place === undefined ? {} : { place: clipLine(input.place, CHANGE_ENTRY_PLACE_MAX) })
  }) satisfies EffectTarget

export const launchedAppTarget = (bundleId: string): EffectTarget =>
  appTarget({
    objectId: bundleId,
    title: `Launched ${bundleName(bundleId)}`,
    place: bundleName(bundleId)
  })
