import { readFileSync, readdirSync } from "node:fs"
import { join, relative, resolve } from "node:path"

const root = resolve(import.meta.dirname, "..")
const src = join(root, "apps/desktop/src")

const FILL = /var\(--(?:state-(?:hover|selected)-bg|workspace-rail-(?:hover|selected)-bg)\)/
const ROW_NAME = /\.[\w-]*(?:-row|__row|-item|__item|-option|__option|-entry|__entry)(?![\w-])/

const IGNORES = new Map([])

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? walk(path) : [path]
  })

function* rules(text) {
  const body = text.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "))
  const stack = []
  let start = 0
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index]
    if (char === "{") {
      stack.push({ head: body.slice(start, index).trim(), at: index })
      start = index + 1
    } else if (char === "}") {
      const open = stack.pop()
      if (open && !open.head.startsWith("@")) {
        const inner = body.slice(open.at + 1, index)
        if (!inner.includes("{")) yield { selector: open.head, declarations: inner, offset: open.at }
      }
      start = index + 1
    }
  }
}

const lineOf = (text, offset) => text.slice(0, offset).split("\n").length

function selectors(head) {
  const parts = []
  let depth = 0
  let current = ""
  for (const char of head) {
    if (char === "(" || char === "[") depth += 1
    if (char === ")" || char === "]") depth -= 1
    if (char === "," && depth === 0) {
      parts.push(current.trim())
      current = ""
    } else current += char
  }
  parts.push(current.trim())
  return parts.filter(Boolean)
}

const subject = (selector) => selector.split(/\s+(?![^(]*\))|\s*[>+~]\s*(?![^(]*\))/).filter(Boolean).at(-1) ?? selector

const interactive = /:hover|\[data-selected|\[aria-selected|\[aria-current|\[data-active|\[data-highlighted|:is\([^)]*:hover/

const found = new Map()
const seen = new Set()
for (const path of walk(src).filter((file) => file.endsWith(".css"))) {
  const rel = relative(src, path)
  if (rel === "components/layout/row-list.css") continue
  const text = readFileSync(path, "utf8")
  for (const rule of rules(text)) {
    if (!/(?:^|[;\s])background(?:-color)?\s*:/.test(rule.declarations)) continue
    const fills = rule.declarations.match(/background(?:-color)?\s*:\s*([^;]+)/g) ?? []
    if (!fills.some((fill) => FILL.test(fill))) continue
    for (const selector of selectors(rule.selector)) {
      if (!interactive.test(selector)) continue
      const named = subject(selector).match(ROW_NAME)
      if (named === null) continue
      const key = `${rel}::${named[0]}`
      seen.add(key)
      if (!IGNORES.has(key)) found.set(key, `${rel}:${lineOf(text, rule.offset)}  ${selector.replace(/\s+/g, " ")}`)
    }
  }
}

const ACTIVITY_CHASSIS = /(?:\.automation-detail__run(?:-ledger|-fold(?:-body|-in)?)?(?![\w-])|\[data-automation-activity-row(?:[=\]]))/
const CHASSIS_DECLARATION = /(?:^|[;\s])(?:display|grid[^:]*|(?:min-|max-)?(?:width|height|inline-size|block-size)|padding[^:]*|margin[^:]*|gap|(?:row|column)-gap|background(?:-color)?|border(?:-radius)?|transition|visibility|opacity)\s*:/
for (const path of walk(src).filter((file) => file.endsWith(".css"))) {
  const rel = relative(src, path)
  if (rel === "components/layout/row-list.css") continue
  const text = readFileSync(path, "utf8")
  for (const rule of rules(text)) {
    if (!selectors(rule.selector).some((selector) => ACTIVITY_CHASSIS.test(subject(selector)))) continue
    if (!CHASSIS_DECLARATION.test(rule.declarations)) continue
    found.set(`${rel}::activity-chassis`, `${rel}:${lineOf(text, rule.offset)} Activity rows and skip folds use RowList/ListRow; delete this local chassis.`)
  }
}

const OWNERS = new Set([
  "design/base.css",
  "design/foundation.css",
  "components/layout/row-list.css",
  "components/layout/panel-rows.css",
  "components/layout/row-hairlines.css",
  "components/layout/layout.css"
])
const INSET_VAR = /(?:^|[;\s{])(--row-inset|--row-divider-top)\s*:/
const cardSource = readFileSync(join(src, "components/layout/Layout.tsx"), "utf8")
if (/\bROW_LIST_HAIRLINES\b/.test(cardSource))
  found.set("card-rows-hairlines", "components/layout/Layout.tsx Card rows use ROW_LIST; keep the shared fill gap without separators.")
const LINE = /var\(--(?:line|line-strong|edge)\)/
const GROUP_NAME = /\.[\w-]*(?:-row|__row|-item|__item|-option|__option|-entry|__entry|-group|__group|-sep|__sep|-separator|__separator)(?![\w-])/
const SEPARATOR = /\.[\w-]*(?:-sep|__sep|-separator|__separator)(?![\w-])/
const SIBLING = /[+~]|:not\(:(?:first|last)-child\)/
const hairline = (declarations) =>
  /border-(?:top|bottom|block(?:-start|-end)?)\s*:[^;]*var\(--(?:line|line-strong|edge)\)/.test(declarations) ||
  (/(?:^|[;\s])height\s*:\s*(?:1px|var\(--border-width\))/.test(declarations) &&
    LINE.test((declarations.match(/background(?:-color)?\s*:[^;]*/) ?? [""])[0]))
const LINE_IGNORES = new Map([
  [
    "components/ui/ask.css::.ask-stack > .ask-block + .ask-block",
    "Questions stacked in one card: blocks with buttons, not rows with a fill; the open one is a card state across its whole block."
  ],
  [
    "features/work/task-chat.css::.task-peek__panel > * + *",
    "Sections of the Task peek's tab: headings and prose, no row fill beside the rule."
  ],
  [
    "app/shell/sidebar.css::.sidebar-card__sep",
    "An 18px dash between the collapsed sidebar card's app marks: a mark group break, not a line between rows."
  ],
  [
    "features/chat/answer-ui/answer-ui.css::.au-block .au-table__row + .au-table__row > .au-table__cell",
    "A data table's cell rule: table rows take no fill, and a table's line runs across its cells."
  ]
])
const linesSeen = new Set()
const lines = []
const rowStackOwner = readFileSync(join(src, "components/layout/row-list.css"), "utf8")
for (const rule of rules(rowStackOwner)) {
  if (!/flex-direction\s*:\s*column/.test(rule.declarations)) continue
  for (const selector of selectors(rule.selector)) {
    if (!selector.includes(":has(") || !selector.includes(".list-row")) continue
    let depth = 0
    let descendant = false
    for (const char of selector) {
      if (char === "(" || char === "[") depth += 1
      if (char === ")" || char === "]") depth -= 1
      if (depth === 0 && /\s/.test(char)) descendant = true
    }
    if (descendant && !/^:where\(\.layout-card\[data-kind=["']rows["']\]\)/.test(selector))
      lines.push(`components/layout/row-list.css:${lineOf(rowStackOwner, rule.offset)}  Descendant row stacks belong to explicit rows Cards; keep horizontal rail action clusters outside this conversion.`)
  }
}
for (const path of walk(src).filter((file) => file.endsWith(".css"))) {
  const rel = relative(src, path)
  if (OWNERS.has(rel)) continue
  const text = readFileSync(path, "utf8")
  for (const rule of rules(text)) {
    const where = `${rel}:${lineOf(text, rule.offset)}  ${rule.selector.replace(/\s+/g, " ")}`
    if (/\.automation-setup-(?:group|trigger)(?![\w-])/.test(rule.selector) &&
      /(?:^|[;\s])(?:margin[^:]*|padding[^:]*|(?:row-|column-)?gap|--row-divider[^:]*)\s*:/.test(rule.declarations))
      lines.push(`${where}\n  Run setup groups inherit the shared row-list gap; delete this local spacing or divider.`)
    if (/\.settings-space-(?:band|top)(?![\w-])[^{}]*::before/.test(rule.selector) &&
      /display\s*:\s*none/.test(rule.declarations))
      lines.push(`${where}\n  Rows cards have no separators; delete this Settings-only hiding rule.`)
    const inset = rule.declarations.match(INSET_VAR)
    if (inset !== null) lines.push(`${where}\n  ${inset[1]} belongs to design/base.css and design/foundation.css: one gap for every row's fill.`)
    for (const selector of selectors(rule.selector)) {
      if (!GROUP_NAME.test(selector) && !SIBLING.test(selector)) continue
      if (!SIBLING.test(selector) && !SEPARATOR.test(subject(selector))) continue
      if (!hairline(rule.declarations)) continue
      const key = `${rel}::${selector.replace(/\s+/g, " ")}`
      linesSeen.add(key)
      if (LINE_IGNORES.has(key)) continue
      lines.push(
        `${where}\n  a hairline between rows is the row divider (design/foundation.css, Rows and the hairlines between them): join its selector list instead of drawing a line.`
      )
      break
    }
  }
}
for (const key of LINE_IGNORES.keys())
  if (!linesSeen.has(key)) lines.push(`"${key}" is on the line ignore list but draws no hairline; remove it.`)

// content-visibility clips paint and hit-testing at the wrapper's box, and
// overflow-clip-margin does not widen that clip: a row whose fill reaches past
// its wrapper (a Details card's row, a trail row) loses the fill's corners and
// its outer pixels to the pointer. design/list-performance.css holds every
// such wrapper and gives each its fill's reach (--fill-reach), so no other
// stylesheet declares it.
const CONTAIN_OWNER = "design/list-performance.css"
for (const path of walk(src).filter((file) => file.endsWith(".css"))) {
  const rel = relative(src, path)
  if (rel === CONTAIN_OWNER) continue
  const text = readFileSync(path, "utf8")
  for (const rule of rules(text))
    if (/(?:^|[;\s])content-visibility\s*:\s*auto/.test(rule.declarations))
      lines.push(
        `${rel}:${lineOf(text, rule.offset)}  ${rule.selector.replace(/\s+/g, " ")}\n  content-visibility clips a row's fill at its wrapper: add the wrapper to ${CONTAIN_OWNER}, with its fill's reach (--fill-reach).`
      )
}
const GROUP_BOX_NAME = /\.[\w-]*(?:-surface|__surface|-card|__card|-list|__list|-ledger|__ledger|-section|__section|-group|__group|-block|__block|-panel|__panel)(?![\w-])/
const GROUP_FILL = /background(?:-color)?\s*:\s*var\(--(?:panel|panel-soft|panel-strong|surface-muted|card|group-fill|floating)\)/
const boxes = (declarations) =>
  (GROUP_FILL.test(declarations) && /border-radius|box-shadow/.test(declarations)) ||
  (/border\s*:\s*1px solid var\(--(?:edge|edge-strong|line|line-strong)\)/.test(declarations) &&
    /border-radius/.test(declarations))
const BOX_IGNORES = new Map([
  ["app/hand-note.css::.hand-note__card", "A floating note over the window, not a group of rows."],
  ["app/shell/shell.css::.update-notes-card", "A tooltip card of release notes, floating."],
  ["app/shell/sidebar.css::.sidebar-card", "The sidebar's own shell."],
  ["components/layout/card-layout.css::.settled-card", "A chat card: an answered question in the transcript."],
  ["design/app.css::.quick-capture-card", "A floating capture window."],
  ["design/app.css::.surface-panel", "Popover furniture, floating."],
  ["design/foundation.css::.surface-panel", "A context menu, floating."],
  ["features/chat/answer-ui/answer-ui.css::.au-list", "A chat answer card."],
  ["features/chat/chat.css::.board-approval-card", "A chat approval card."],
  ["features/memory/memory.css::.mw-instrument-surface", "Memory's floating context plane shell."]
])
const boxesSeen = new Set()
for (const path of walk(src).filter((file) => file.endsWith(".css"))) {
  const rel = relative(src, path)
  if (rel === "components/layout/row-list.css" || rel === "components/layout/layout.css") continue
  const text = readFileSync(path, "utf8")
  for (const rule of rules(text)) {
    if (!boxes(rule.declarations)) continue
    for (const selector of selectors(rule.selector)) {
      const named = subject(selector).match(GROUP_BOX_NAME)
      if (named === null) continue
      const key = `${rel}::${named[0]}`
      boxesSeen.add(key)
      if (BOX_IGNORES.has(key)) continue
      lines.push(
        `${rel}:${lineOf(text, rule.offset)}  ${selector.replace(/\s+/g, " ")}\n  a group of rows sits on the one card (Card, components/layout): wear it instead of boxing the group again.`
      )
    }
  }
}
for (const key of BOX_IGNORES.keys())
  if (!boxesSeen.has(key)) lines.push(`"${key}" is on the box ignore list but boxes nothing; remove it.`)

const CONTROL_CORNER_OWNERS = new Map([
  ["components/layout/layout.css:::is(.doc-tab, .line-field)[data-end=\"icon\"] > .line__end", "max(0px, calc(var(--end-host-radius) - var(--line-end-min)))"]
])
const ICON_CORNER_OWNERS = new Map([
  ["design/foundation.css::.arden-icon-button", "var(--end-control-radius, var(--r-icon))"],
  ['design/foundation.css::.arden-icon-button:is([data-icon-footprint="inline"], [data-icon-footprint="row"])', "var(--r-tag)"]
])
const PROFILE_CONTROL_CORNERS = new Map([
  [".arden-icon-button", "var(--icon-button-radius)"],
  [".arden-button", "var(--r-control)"],
  [".arden-field", "var(--r-control)"],
  [":where(.arden-field-shell)", "var(--r-control)"],
  [".arden-pill-tab", "var(--r-control)"]
])
const iconCornersSeen = new Set()
const profileControlsSeen = new Set()
const controlCornersSeen = new Set()
const RADIUS_DECL = /(?:^|[;\s{])((?:border(?:-[a-z]+)*-radius)|--[\w-]*radius[\w-]*)\s*:\s*([^;]+)/g
const RADIUS_SUM = /(?:calc|min|max)\([^;]*var\(--(?:r-|surface-radius|end-host-radius|typeset-radius)/
const CORNER_IGNORES = new Map([
  ['design/foundation.css::html[data-corners="square"] .switch-control-knob', "A switch knob follows its explicit small control track, independent of Card nesting."],
  ["design/typeset.css::.md.typeset :where(kbd)", "A key chip's own corner, in em against the prose radius; nothing nests in it."],
  ["design/typeset.css::.md.typeset :where(:not(pre) > code)", "An inline code chip's own corner, in em; nothing nests in it."],
  ["app/shell/sidebar.css::.sidebar-card", "The collapsed sidebar card's outer corner, built outward from the controls it holds."],
])
const cornersSeen = new Set()
for (const path of walk(src).filter((file) => file.endsWith(".css"))) {
  const rel = relative(src, path)
  const text = readFileSync(path, "utf8")
  for (const rule of rules(text)) {
    const where = `${rel}:${lineOf(text, rule.offset)}  ${rule.selector.replace(/\s+/g, " ")}`
    const owner = `${rel}::${rule.selector.replace(/\s+/g, " ").trim()}`
    if (rel === "design/foundation.css" && PROFILE_CONTROL_CORNERS.has(rule.selector.trim())) {
      const radius = rule.declarations.match(/(?:^|[;\s{])border-radius\s*:\s*([^;]+)/)?.[1].trim()
      if (radius !== PROFILE_CONTROL_CORNERS.get(rule.selector.trim()))
        lines.push(`${where}\n  this compact control keeps its profile corner, independent of ancestor fills.`)
      profileControlsSeen.add(rule.selector.trim())
    }
    if (/--r-line\b|--r-content-inset\b|data-r-line/.test(rule.selector + rule.declarations))
      lines.push(`${where}\n  compact controls own their profile shape; do not restore inherited surface control corners.`)
    for (const [, value] of rule.declarations.matchAll(/(?:^|[;\s{])--icon-button-radius\s*:\s*([^;]+)/g)) {
      if (iconCornersSeen.has(owner) || ICON_CORNER_OWNERS.get(owner) !== value.replace(/\s+/g, " ").trim())
        lines.push(`${where}\n  Icon Button owns its profile and footprint corners.`)
      iconCornersSeen.add(owner)
    }
    for (const [, value] of rule.declarations.matchAll(/(?:^|[;\s{])--end-control-radius\s*:\s*([^;]+)/g)) {
      if (controlCornersSeen.has(owner) || CONTROL_CORNER_OWNERS.get(owner) !== value.replace(/\s+/g, " ").trim())
        lines.push(`${where}\n  --end-control-radius belongs only to the shared attached-close EndSlot.`)
      controlCornersSeen.add(owner)
    }
    if (/(?:^|[;\s{])--r-inner\s*:/.test(rule.declarations) && owner !== "design/base.css:::root") {
      lines.push(`${where}\n  --r-inner belongs to the one nested-corner rule (components/layout/corners.css): state --surface-radius and --surface-inset and join its list.`)
      continue
    }
    for (const [, , value] of rule.declarations.matchAll(RADIUS_DECL)) {
      if (!RADIUS_SUM.test(value)) continue
      const key = `${rel}::${rule.selector.replace(/\s+/g, " ").trim()}`
      cornersSeen.add(key)
      if (CORNER_IGNORES.has(key) || CONTROL_CORNER_OWNERS.has(key)) continue
      lines.push(`${where}\n  a nested corner is the one rule's (components/layout/corners.css): read the fill --r-self instead of writing the arithmetic.`)
    }
  }
}
for (const selector of PROFILE_CONTROL_CORNERS.keys())
  if (!profileControlsSeen.has(selector)) lines.push(`${selector} no longer has its shared profile corner owner.`)
for (const key of ICON_CORNER_OWNERS.keys())
  if (!iconCornersSeen.has(key)) lines.push(`"${key}" no longer publishes its icon corner.`)
for (const key of CONTROL_CORNER_OWNERS.keys())
  if (!controlCornersSeen.has(key)) lines.push(`"${key}" no longer publishes its control corner; update the exact owner contract.`)
for (const key of CORNER_IGNORES.keys())
  if (!cornersSeen.has(key)) lines.push(`"${key}" is on the corner ignore list but sums no radius; remove it.`)

const LINE_OWNERS = new Set(["design/base.css", "design/foundation.css", "components/layout/layout.css"])
const LINE_PAD = /(?:^|[;\s{])((?:padding|margin)(?:-inline(?:-start|-end)?|-left|-right)?)\s*:\s*([^;]+)/g
const LINE_VAR = /var\(--(?:content-line|surface-inset|peek-pad|card-inset)\)/
for (const path of walk(src).filter((file) => file.endsWith(".css"))) {
  const rel = relative(src, path)
  if (LINE_OWNERS.has(rel)) continue
  const text = readFileSync(path, "utf8")
  for (const rule of rules(text)) {
    for (const [, property, value] of rule.declarations.matchAll(LINE_PAD)) {
      if (!LINE_VAR.test(value)) continue
      lines.push(
        `${rel}:${lineOf(text, rule.offset)}  ${rule.selector.replace(/\s+/g, " ")} { ${property}: ${value.trim()} }\n  the content line is the one rule's (design/foundation.css, The content line): wear CONTENT_LINE on the region instead of padding to it here.`
      )
    }
  }
}

for (const line of lines) console.error(`css:rows: ${line}`)

const stale = [...IGNORES.keys()].filter((key) => !seen.has(key))
for (const key of stale) console.error(`css:rows: "${key}" is on the ignore list but no longer fills a row; remove it.`)
for (const where of found.values())
  console.error(
    `css:rows: ${where}\n  a row's hover or selected fill belongs to the list row (components/ui/ListRow.tsx): wear .list-row and set its --row-* variables.`
  )
if (found.size + stale.length + lines.length > 0) process.exit(1)
console.log(`css:rows: ok (${IGNORES.size} listed surfaces keep a fill of their own)`)
