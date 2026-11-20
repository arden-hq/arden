import { relative } from "node:path"
import { rulesOf, selectorsOf, subjectOf } from "./css-audit.mjs"

const REACH_PIECES = [
  "list-row", "arden-field", "card-foot", "arden-icon-button", "surface-head", "line", "layout-card",
  "arden-button", "menu-row", "disclosure", "fact-list", "arden-pill-tab", "arden-callout"
]
const REACH_DECLARATION =
  /(?<![-\w])(?:(?:padding|margin|inset)(?:-[a-z]+)*|gap|row-gap|column-gap|border(?:-[a-z]+)*-radius|--row-[\w-]+|--hang-[\w-]+|--[\w-]*inset[\w-]*)\s*:/g
const bareRule = (cls, selector) =>
  new RegExp(`^\\.${cls}(?:\\[[^\\]]*\\]|::?[\\w-]+(?:\\([^)]*\\))?)*$`).test(selector.trim())

const parentPlacement = new Map([
  ["card-layout.css", new Map([
    ['.approval-sections[data-kind="automation"] > .disclosure', ["--row-hang-edge", "--row-content-inset"]]
  ])],
  ["composer-picker.css", new Map([
    [".composer-picker-section > .list-row", ["--row-pad-inline", "--row-lead-size", "--row-gap"]]
  ])],
  ["fact-list.css", new Map([
    ['.fact-list[data-layout="document"] .fact.list-row', ["column-gap", "margin-block"]],
    ['.fact-list[data-layout="document"] .list-row:not(.fact)', ["--row-gap", "margin-block"]]
  ])],
  ["panel-rows.css", new Map([
    [":scope :is(.list-row, .list-row-line):not(:where(.list-row *, .list-row-line *))", ["--row-pad-inline", "--row-gap", "--row-column-gap", "margin"]]
  ])],
  ["rail-list.css", new Map([
    ['.rail-content[data-kind="state"] > .arden-callout', ["--callout-inset"]]
  ])],
  ["rich-text-field.css", new Map([
    [".rich-text-field-frame.arden-field", ["padding"]]
  ])],
  ["selection-track.css", new Map([
    ['[data-selection-track="instruments"] :is([data-selection-value], .arden-icon-button[data-icon-footprint="padded"])', ["padding"]]
  ])],
  ["split-action.css", new Map([
    [".split-action > :is(.arden-button, .arden-icon-button)", ["border-radius"]]
  ])]
])
const placementProperties = (name, selector) => {
  const layoutPath = /^apps\/desktop\/src\/components\/layout\/([^/]+)$/.exec(name)
  return layoutPath === null ? undefined : parentPlacement.get(layoutPath[1])?.get(selector.replace(/\s+/g, " "))
}

export function countSpacingReaches({ css, root, text, rowScaleOwner, reservedPlacement }) {
  const pieceOwners = new Map(REACH_PIECES.map((cls) => [cls, new Set()]))
  pieceOwners.get("list-row").add(rowScaleOwner)
  pieceOwners.get("list-row").add("apps/desktop/src/components/layout/control-metrics.css")
  pieceOwners.get("list-row").add("apps/desktop/src/components/layout/corners.css")
  for (const path of css) {
    const name = relative(root, path)
    if (/visualization\.css$/.test(name)) continue
    for (const rule of rulesOf(text(path)))
      for (const selector of selectorsOf(rule.selector))
        for (const cls of REACH_PIECES)
          if (cls !== "list-row" && bareRule(cls, selector)) pieceOwners.get(cls).add(name)
  }
  const reachCounts = {}
  for (const path of css) {
    const name = relative(root, path)
    if (/visualization\.css$/.test(name)) continue
    for (const rule of rulesOf(text(path))) {
      if (reservedPlacement(name, rule)) continue
      const classes = new Set()
      for (const selector of selectorsOf(rule.selector))
        for (const cls of REACH_PIECES)
          if (new RegExp(`\\.${cls}(?![\\w-])`).test(subjectOf(selector)) && !pieceOwners.get(cls).has(name)) classes.add(cls)
      if (classes.size === 0) continue
      const placed = placementProperties(name, rule.selector)
      const found = (rule.declarations.match(REACH_DECLARATION) ?? [])
        .filter((declaration) => !placed?.includes(declaration.replace(/\s*:$/, ""))).length
      if (found > 0) reachCounts[name] = (reachCounts[name] ?? 0) + found
    }
  }
  return reachCounts
}

const REFERENCE_OWNER = "apps/desktop/src/components/layout/reference-list.css"
const COUNT_CLASS = /\.(?:arden-tab-count|mw-instrument-count)(?![\w-])/
const COUNT_SPACING = /(?:^|[;\s])(?:margin(?:-[\w-]+)?|padding(?:-[\w-]+)?|gap|column-gap)\s*:/

export function rowReachProblems(name, rule, where, subjects) {
  const problems = []
  if (/--(?:reference|history)-(?:inset|fill-inset|row-pad)\s*:/.test(rule.declarations) || (name === REFERENCE_OWNER && /--row-(?:inset|content-inset|pad-inline|edge)\s*:/.test(rule.declarations)))
    problems.push(`${where}  Reference and history rows read the container's --row-inset and --row-content-inset (the text line); a private reach puts their words off it.`)
  if (!name.endsWith("design/foundation.css") && /--tab-(?:count|content)-gap\s*:/.test(rule.declarations))
    problems.push(`${where}  The gap before a tab or switcher count is one token, --tab-count-gap in design/foundation.css.`)
  if (subjects.some((subject) => COUNT_CLASS.test(subject)) && COUNT_SPACING.test(rule.declarations) && !rule.declarations.includes("var(--tab-count-gap)"))
    problems.push(`${where}  A count's distance from its label comes from --tab-count-gap, never a per-count margin or padding.`)
  if (/--pill-tab-pad\s*:/.test(rule.declarations) && !PILL_PAD_OWNERS.some((owner) => name.endsWith(owner)))
    problems.push(`${where}  --pill-tab-pad comes from .arden-pill-tabs (the surface's text line minus --row-inset); a screen never sets it.`)
  return problems
}

const PILL_PAD_OWNERS = ["design/foundation.css", "components/layout/layout.css", "components/ui/document-tabs.css"]
const POPOVER_OWNER = "apps/desktop/src/components/ui/anchored-popover.css"

export function popoverContainmentProblems(name, css) {
  if (name !== POPOVER_OWNER) return []
  const held = /\.surface-popover\s*>\s*\.scroll-frame__body\s*\{[^}]*overflow-wrap:\s*break-word/.test(css) && /\.surface-popover\s*>\s*\.scroll-frame__body\s*>\s*\*\s*\{[^}]*min-width:\s*0/.test(css)
  return held ? [] : [`${name}  The popover shell must hold its content to the shell width (overflow-wrap: break-word on the body, min-width: 0 on its children); a long token must not push a card past its edge.`]
}

const POPOVER_SHELL = /\.surface-popover(?![\w-])/
const POPOVER_RECIPE = /(?:^|[;\s])(?:overflow-wrap|word-break|(?:min-|max-)?width)\s*:/

export function popoverRecipeProblems(name, rule, where, subjects) {
  if (name === POPOVER_OWNER || name.endsWith("design/foundation.css") || name.endsWith("design/app.css")) return []
  if (!subjects.some((subject) => POPOVER_SHELL.test(subject)) || !POPOVER_RECIPE.test(rule.declarations)) return []
  return [`${where}  A popover's width and long-word wrapping belong to components/ui/anchored-popover.css (the size prop and the shell rule); a screen never sets them on the shell.`]
}
