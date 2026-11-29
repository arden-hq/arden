import { join, relative } from "node:path"

const MOTION_TOKEN_SOURCE = "motion"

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

  const declared = new Map(Object.keys(MOTION_CSS_VARIABLES).map((name) => [name, MOTION_TOKEN_SOURCE]))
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
    for (const match of body.matchAll(/\[(--[\w-]+):/g)) note(declared, match[1], where(match.index))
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
    ([name, where]) => where !== MOTION_TOKEN_SOURCE && !read.has(name) && !inFamily(name)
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
  "inline spacing": "use design tokens or Tailwind spacing utilities instead of inline style spacing"
}

export function reportAdhocValues({ root, ts, css, text, forbidden }) {
  const report = (kind, name, found) => {
    if (found !== null && found.length > 0)
      forbidden.push(`${name}  ${found.length} raw ${kind}: ${ADHOC_FIX[kind]}.`)
  }
  for (const path of ts) {
    const name = relative(root, path)
    if (VALUE_OWNERS.test(name)) continue
    const body = text(path).replace(/^\s*\/\/.*$/gm, "")
    report("colour", name, body.match(RAW_COLOUR))
    report("size", name, body.match(RAW_SIZE))
    report("inline spacing", name, body.match(INLINE_SPACING))
  }
  for (const path of css) {
    const name = relative(root, path)
    if (VALUE_OWNERS.test(name)) continue
    const found = rulesOf(text(path)).flatMap((rule) => rule.declarations.match(RAW_COLOUR) ?? [])
    report("colour", name, found.length > 0 ? found : null)
  }
}

export function reportDesignTokenSafety({ root, src, css, ts, text, lineOf, forbidden }) {
  const resetStyles = text(join(src, "design/reset.css"))
  if (!/:where\(:focus-visible\)\s*\{[^}]*outline:\s*2px solid/.test(resetStyles)) {
    forbidden.push(
      "apps/desktop/src/design/reset.css  the :where(:focus-visible) safety net is missing: a focusable without a house rule would show the browser outline."
    )
  }

  for (const path of [...css, ...ts]) {
    const name = relative(root, path)
    const body = text(path)
    if (!name.endsWith("design/base.css")) {
      for (const match of body.matchAll(/--(ramp-(?:shadow-)?\d|surface-[1-8]\b|shadow-[678]\b)/g))
        forbidden.push(
          `${name}:${lineOf(body, match.index)}  --${match[1]} is the raw ramp: read a role token instead.`
        )
    }
    for (const match of body.matchAll(
      /(?<![-\w])(?:(?:animation|scroll|view)-timeline(?:-[a-z]+)?|timeline-scope|(?:animation|scroll|view)Timeline(?:Name|Axis|Inset)?|timelineScope)(?![-\w])|\bnew (?:Scroll|View)Timeline\b/g
    ))
      forbidden.push(
        `${name}:${lineOf(body, match.index)}  a scroll-driven animation (${match[0]}) crashes the Electron 43 renderer with text selected: write the value from the scroll handler (components/ui/scrollFade.ts).`
      )
  }

  const PLACEHOLDER_OWN = [
    ".inline-edit",
    "[data-proposed]",
    "visualization.css"
  ]
  for (const path of css) {
    const name = relative(root, path)
    if (name.endsWith("visualization.css")) continue
    const body = text(path)
    const where = (index) => `${name}:${lineOf(body, index)}`
    for (const match of body.matchAll(/prefers-reduced-motion/g))
      forbidden.push(
        `${where(match.index)}  reduced motion is read from the OS alone: write :where(:root[data-reduce-motion="true"]) { … } (or "false" for the no-preference case), which is the app setting or the OS.`
      )
    for (const rule of rulesOf(body)) {
      if (
        !name.endsWith("design/base.css") &&
        /:disabled|\[disabled\]|aria-disabled|is-disabled/.test(
          rule.selector.replace(/:where\(\s*:not\([^)]*\)\s*\)|:not\([^)]*\)/g, "")
        ) &&
        /(?<![-\w])opacity\s*:\s*0?\.\d+/.test(rule.declarations)
      )
        forbidden.push(
          `${where(rule.index)}  a disabled rule writes its own opacity: use var(--opacity-disabled); base.css already dims every disabled control.`
        )
      for (const declaration of rule.declarations.matchAll(
        /(?<![-\w])(?:transition|animation)(?:-duration|-delay|-timing-function)?\s*:\s*([^;]+)/g
      )) {
        const times = [...declaration[1].matchAll(/(?<![-\w.])(\d*\.?\d+)(ms|s)\b/g)].filter(
          (time) => Number(time[1]) !== 0 && time[0] !== "1ms"
        )
        if (times.length > 0 || /cubic-bezier\(|linear\(/.test(declaration[1]))
          forbidden.push(
            `${where(rule.index)}  a raw length or curve in "${declaration[0].trim()}": read var(--motion-*) and var(--smooth-out) / --ease-snap / --ease-move (lib/motion/tokens.ts).`
          )
      }
      if (
        /^:root\[data-theme=["'](?:dark|light)["']\]$/.test(rule.selector) &&
        /(?:^|[;\s])--[\w-]+\s*:/.test(rule.declarations)
      )
        forbidden.push(
          `${where(rule.index)}  a theme block declares tokens: write light-dark(light, dark) on the token itself.`
        )
      if (
        !name.endsWith("design/base.css") &&
        /color-mix\(in oklab, var\(--(?:danger|success|warning)\) \d+%, (?:transparent|var\(--(?:paper|panel)\))\)/.test(
          rule.declarations
        )
      )
        forbidden.push(
          `${where(rule.index)}  a status tint is mixed by hand: use --danger-bg / --danger-line (and the success and warning pairs).`
        )
      if (/(?:::placeholder|\[data-placeholder\])/.test(rule.selector)) {
        if (!PLACEHOLDER_OWN.some((part) => name.endsWith(part) || rule.selector.includes(part))) {
          const color = /(?:^|[;\s])color:\s*([^;]+)/.exec(rule.declarations)
          if (color !== null && color[1].trim() !== "var(--placeholder)")
            forbidden.push(
              `${where(rule.index)}  ${rule.selector.slice(0, 60)}: a placeholder colour of its own. Use var(--placeholder) (design/base.css).`
            )
        }
      }
    }
  }

  const nonInheritingProps = new Map()
  for (const path of css) {
    const body = text(path)
    const name = relative(root, path)
    for (const match of body.matchAll(/@property\s+(--[\w-]+)\s*\{([^}]*)\}/g)) {
      if (/\binherits\s*:\s*false\b/.test(match[2]) && !/\binitial-value\s*:/.test(match[2])) {
        nonInheritingProps.set(match[1], `${name}:${lineOf(body, match.index)}`)
      }
    }
  }
  if (nonInheritingProps.size > 0) {
    for (const path of css) {
      const body = text(path)
      const name = relative(root, path)
      for (const match of body.matchAll(/(?<=[{;]\s*)(--[\w-]+)\s*:\s*inherit\b/g)) {
        const declaredAt = nonInheritingProps.get(match[1])
        if (declaredAt !== undefined) {
          forbidden.push(
            `${name}:${lineOf(body, match.index)}  ${match[1]}: inherit reads guaranteed-invalid from intermediate wrappers because ${declaredAt} declares @property ${match[1]} with inherits: false and no initial-value.`
          )
        }
      }
    }
  }
}
