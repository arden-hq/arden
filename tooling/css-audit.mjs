import { readFileSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"

export const LAYOUT_FOREIGN = /visualization\.css$/
export const FEATURE_CSS = /^apps\/desktop\/src\/(?:features|app)\//

const EXTERNAL = new Map([
  ["--available-height", "Base UI popup positioner"],
  ["--available-width", "Base UI popup positioner"],
  ["--transform-origin", "Base UI popup positioner"],
  ["--scroll-area-thumb-height", "Base UI scroll area"],
  ["--scroll-area-thumb-width", "Base UI scroll area"],
  ["--lift", "Sonner toaster"],
  ["--lift-amount", "Sonner toaster"],
  ["--offset", "Sonner toaster"],
  ["--scale", "Sonner toaster"],
  ["--toasts-before", "Sonner toaster"],
  ["--value", "model-authored visualization HTML (style attribute)"],
  ["--v", "model-authored visualization HTML (style attribute)"]
])

export async function reportTokenReferences({ css, ts, text, lineOf, src, root }) {
  const { MOTION_CSS_VARIABLES } = await import(join(src, "lib/motion/tokens.ts"))

  const declared = new Map(Object.keys(MOTION_CSS_VARIABLES).map((name) => [name, "motion"]))
  const read = new Map()
  const note = (map, name, where) => map.has(name) || map.set(name, where)

  function themeSpans(body) {
    const spans = []
    for (const match of body.matchAll(/@theme\b[^{]*\{/g)) {
      let depth = 1
      let at = match.index + match[0].length
      while (depth > 0 && at < body.length) {
        if (body[at] === "{") depth++
        else if (body[at] === "}") depth--
        at++
      }
      spans.push([match.index, at])
    }
    return spans
  }

  for (const path of css) {
    const body = text(path)
    const where = (index) => `${relative(root, path)}:${lineOf(body, index)}`
    const theme = themeSpans(body)
    for (const match of body.matchAll(/(?<=[{;]\s*)(--[\w-]+)\s*:/g)) {
      note(declared, match[1], where(match.index))
      if (theme.some(([start, end]) => match.index > start && match.index < end))
        note(read, match[1], "@theme")
    }
    for (const match of body.matchAll(/var\(\s*(--[\w-]+)/g)) note(read, match[1], where(match.index))
  }

  for (const path of ts) {
    const body = text(path)
    const where = (index) => `${relative(root, path)}:${lineOf(body, index)}`
    for (const match of body.matchAll(/var\(\s*(--[\w-]+)/g)) note(read, match[1], where(match.index))
    for (const match of body.matchAll(/["'`](--[\w-]+)["'`]/g)) {
      note(declared, match[1], where(match.index))
      note(read, match[1], where(match.index))
    }
  }

  const families = [...ts, ...css].flatMap((path) =>
    [...text(path).matchAll(/(--[\w-]*?-?)\$\{/g)].map((match) => match[1])
  )
  const inFamily = (name) => families.some((prefix) => prefix.length > 2 && name.startsWith(prefix))

  const undeclared = [...read].filter(
    ([name]) => !declared.has(name) && !EXTERNAL.has(name) && !inFamily(name) && !name.endsWith("-")
  )
  const unread = [...declared].filter(
    ([name, where]) => where !== "motion" && !read.has(name) && !inFamily(name)
  )

  for (const [name, where] of undeclared)
    console.error(`${where}  ${name} is read but never declared: the declaration using it is invalid.`)
  for (const [name, where] of unread)
    console.error(`${where}  ${name} is declared but never read: delete it.`)
  if (undeclared.length + unread.length > 0) process.exitCode = 1
}

export const rulesOf = (body) =>
  [...body.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selector: match[1].trim(),
    declarations: match[2],
    index: match.index
  }))

export const selectorsOf = (list) => {
  const out = []
  let depth = 0
  let start = 0
  for (let i = 0; i < list.length; i++) {
    const c = list[i]
    if (c === "(" || c === "[") depth++
    else if (c === ")" || c === "]") depth--
    else if (c === "," && depth === 0) {
      out.push(list.slice(start, i))
      start = i + 1
    }
  }
  out.push(list.slice(start))
  return out
}
export const subjectOf = (selector, { conditions = false } = {}) => {
  let depth = 0
  let start = 0
  const s = selector.trim()
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === "(" || c === "[") depth++
    else if (c === ")" || c === "]") depth--
    else if (depth === 0 && /[\s>+~]/.test(c)) start = i + 1
  }
  let subject = s.slice(start)
  if (conditions) return subject
  for (let at = subject.search(/:(?:has|not)\(/); at !== -1; at = subject.search(/:(?:has|not)\(/)) {
    let end = at + 5
    for (let level = 1; end < subject.length && level > 0; end++) {
      if (subject[end] === "(") level++
      else if (subject[end] === ")") level--
    }
    subject = subject.slice(0, at) + subject.slice(end)
  }
  return subject
}

export const shrinkOnly = ({ root, forbidden }, name, counts, over) => {
  const path = join(root, `tooling/baselines/${name}.json`)
  const baseline = JSON.parse(readFileSync(path, "utf8"))
  if (process.argv.includes(`--reseed=${name}`))
    writeFileSync(path, `${JSON.stringify(Object.fromEntries(Object.entries(counts).sort()), null, 2)}\n`)
  else if (process.argv.includes("--update")) {
    const lowered = Object.fromEntries(
      Object.entries(baseline)
        .map(([file, was]) => [file, Math.min(was, counts[file] ?? 0)])
        .filter(([, now]) => now > 0)
    )
    writeFileSync(path, `${JSON.stringify(lowered, null, 2)}\n`)
  }
  for (const [file, now] of Object.entries(counts)) {
    const was = baseline[file] ?? 0
    if (now > was) forbidden.push(over(file, now, was))
  }
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0)
  const was = Object.values(baseline).reduce((sum, count) => sum + count, 0)
  if (total < was && !process.argv.includes("--update"))
    console.log(`css:tokens: ${name} ${total}, baseline ${was}: run \`just ratchet\` to lower it.`)
  return baseline
}

export function reportLayoutBudgets({ root, css, ts, text, forbidden }) {
  const LAYOUT_OWNERS = /^apps\/desktop\/src\/components\/layout\//
  const LAYOUT_CSS =
    /(?<![-\w])(?:(?:padding|margin|inset)(?:-[a-z]+)*|gap|row-gap|column-gap|border(?:-[a-z]+)*-radius)\s*:|clip-path\s*:[^;]*\binset\([^;)]*\bround\b/g
  const LAYOUT_TW =
    /(?<![-\w:[])-?(?:p[xytrblse]?|m[xytrblse]?|gap(?:-[xy])?|space-[xy])-(?:\[[^\]\s]+\]|\d+(?:\.\d+)?|px|auto)(?![-\w])|(?<![-\w:[])rounded(?:-[a-z]+)*(?:-\[[^\]\s]+\])?(?![-\w])/g
  const layoutCounts = {}
  for (const path of [...css, ...ts]) {
    const name = relative(root, path)
    if (LAYOUT_OWNERS.test(name) || LAYOUT_FOREIGN.test(name)) continue
    const body = text(path)
    const count = (body.match(path.endsWith(".css") ? LAYOUT_CSS : LAYOUT_TW) ?? []).length
    if (count > 0) layoutCounts[name] = count
  }
  shrinkOnly(
    { root, forbidden },
    "layout",
    layoutCounts,
    (name, now, was) =>
      `${name}  ${now} padding/margin/gap/radius declarations (baseline ${was}): layout belongs to the primitives (components/layout/, exploration/references/layout-foundation.md); build this from Surface, Section, Card, Row and Stack instead of writing spacing.`
  )

  const DECLARATION = /(?:^|[;{\s])-{0,2}[a-z][\w-]*\s*:[^;{}]+;/g
  const featureCss = {}
  for (const path of css) {
    const name = relative(root, path)
    if (FEATURE_CSS.test(name)) featureCss[name] = (text(path).match(DECLARATION) ?? []).length
  }
  const featureCssBaseline = shrinkOnly(
    { root, forbidden },
    "feature-css",
    featureCss,
    (name, now, was) =>
      `${name}  ${now} declarations (baseline ${was}): feature stylesheets only shrink; move the style to the shared component in components/ (apps/desktop/src/components/README.md).`
  )
  for (const name of Object.keys(featureCss))
    if (featureCssBaseline[name] === undefined)
      forbidden.push(
        `${name}  a stylesheet in feature code: style the shared component in components/ (catalog: apps/desktop/src/components/README.md), or add the role there first.`
      )
}

// Values written by hand where a token exists, which no rule above sees: a colour literal, a
// width, height or offset in a Tailwind bracket, and spacing in an inline style. Colour data
// (logos, the theme palettes, the Space palette) and design/ are where such values live.
const VALUE_OWNERS =
  /^apps\/desktop\/src\/(?:design\/|dev\/|components\/brand\/logos\.tsx$|lib\/theme\/palettes\.ts$|components\/domain\/space-mark\/spacePalette\.ts$)/
const RAW_COLOUR =
  /(?<=["'`\s:(,])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])|\b(?:rgba?|hsla?|oklch|oklab)\((?!\s*(?:var\(|from\b))/gi
const RAW_SIZE =
  /(?<![-\w:[])(?:(?:min-|max-)?(?:w|h)|size|inset(?:-[xy])?|top|right|bottom|left|start|end)-\[\d[\d.]*(?:px|rem)\]/g
const INLINE_SPACING = /style=\{\{[^}]*\b(?:padding|margin|gap|borderRadius)\w*\s*:/g
const ADHOC_FIX = {
  colour: "use a colour role from design/base.css (--ink, --muted, --line, --accent, --control-bg, …)",
  size: "use a size token (--control-size-*, a layout piece) or add the step to the shared piece",
  "inline spacing": "spacing and corners come from Stack, Card, Section and the corner rungs, never an inline style"
}
/** Counts them per file against tooling/baselines/adhoc.json, which only goes down. */
export function reportAdhocValues({ root, ts, css, text, forbidden }) {
  const adhocCounts = {}
  const adhoc = (kind, name, found) => {
    if (found !== null) adhocCounts[`${kind}|${name}`] = found.length
  }
  for (const path of ts) {
    const name = relative(root, path)
    if (VALUE_OWNERS.test(name)) continue
    const body = text(path).replace(/^\s*\/\/.*$/gm, "")
    adhoc("colour", name, body.match(RAW_COLOUR))
    adhoc("size", name, body.match(RAW_SIZE))
    adhoc("inline spacing", name, body.match(INLINE_SPACING))
  }
  for (const path of css) {
    const name = relative(root, path)
    if (VALUE_OWNERS.test(name)) continue
    const found = rulesOf(text(path)).flatMap((rule) => rule.declarations.match(RAW_COLOUR) ?? [])
    adhoc("colour", name, found.length > 0 ? found : null)
  }
  shrinkOnly({ root, forbidden }, "adhoc", adhocCounts, (key, now, was) => {
    const [kind, name] = key.split("|")
    return `${name}  ${now} raw ${kind} (baseline ${was}): ${ADHOC_FIX[kind]}.`
  })
}

/** Hand-made heads, closes, cards, rows and pushes in feature code, per file, against tooling/baselines/copies.json. */
export function reportHandMadeCopies({ root, ts, css, text, forbidden }) {
  const inFeature = (name) => FEATURE_CSS.test(name)
  const copyCounts = {}
  const copy = (kind, name, n = 1) => {
    if (n > 0) copyCounts[`${kind}|${name}`] = (copyCounts[`${kind}|${name}`] ?? 0) + n
  }
  for (const path of ts) {
    const name = relative(root, path)
    if (!inFeature(name) || /\.test\.tsx?$/.test(name)) continue
    const body = text(path)
    copy("head", name, (body.match(/<header\b/g) ?? []).length + (body.match(/className=["'`{][^"'`]*(?:__head|-header)(?![\w-])/g) ?? []).length)
    copy("close", name, (body.match(/<X\s[^>]*size=|aria-label=["']Close/g) ?? []).length)
    copy("push", name, (body.match(/(?<![-\w:[])(?:ml|ms)-auto(?![-\w])/g) ?? []).length)
  }
  for (const path of css) {
    const name = relative(root, path)
    if (/visualization\.css$|components\/layout\//.test(name)) continue
    for (const rule of rulesOf(text(path))) {
      const declarations = rule.declarations
      if (inFeature(name)) {
        if (/(?:^|[;\s])background(?:-color)?\s*:/.test(declarations) && /(?:^|[;\s])padding(?:-[a-z]+)*\s*:/.test(declarations)) copy("card", name)
        if (/(?:^|[;\s])(?:min-)?height\s*:/.test(declarations) && /(?:^|[;\s])padding(?:-[a-z]+)*\s*:/.test(declarations)) copy("row", name)
      }
      copy("push", name, (declarations.match(/(?:^|[;\s])margin-(?:inline-start|left)\s*:\s*auto/g) ?? []).length)
      if (
        /(?:^|[;\s])(?:inset|top|right|bottom|left)(?:-[a-z]+)*\s*:\s*-/.test(declarations) &&
        (/position\s*:\s*absolute/.test(declarations) || /::?(?:before|after)/.test(rule.selector))
      )
        copy("outward", name)
    }
  }
  shrinkOnly(
    { root, forbidden },
    "copies",
    copyCounts,
    (key, now, was) => {
      const [kind, name] = key.split("|")
      return `${name}  ${now} hand-made ${kind} (baseline ${was}): use the shared piece (src/components/README.md) or add the role there first; a second recipe is a bug.`
    }
  )
}
