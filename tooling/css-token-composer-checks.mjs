import { readFileSync, readdirSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { LAYOUT_FOREIGN, rulesOf, selectorsOf, shrinkOnly, subjectOf } from "./css-audit.mjs"
import { PUNCTUATION } from "./node-values.mjs"
import { SELECTOR, CSS_FILE, DECLARATION } from "./css-token-values.mjs"
import { MENU_TRACK_OWNER, FACT_SPAN_OWNER, FACT_LIST_OWNER, isFactValueControl, isFactFieldControl, isFactAction, ROW_SCALE_OWNER } from "./css-token-owners.mjs"


const ROW_SCALE_KIND = Object.freeze({
  leadSize: "lead-size",
  gap: "gap"
})

export const checkComposerAndContent = ({ root, src, css, ts, text, lineOf, forbidden, selectorSubjects }) => {
const COMPOSER_LAYOUT_OWNER = "apps/desktop/src/components/layout/composer-layout.css"
const COMPOSER_CONTROL_OWNER = "apps/desktop/src/components/layout/composer-controls.css"
const COMPOSER_PICKER_OWNER = "apps/desktop/src/components/layout/composer-picker.css"
const COMPOSER_GEOMETRY = /(?<![-\w])(?:padding|margin|inset|gap|row-gap|column-gap)(?:-[a-z]+)*\s*:|--composer-(?:text-inset|overlay|controls|part-gap)[\w-]*\s*:/
for (const path of css) {
  const name = relative(root, path)
  for (const rule of rulesOf(text(path))) {
    const subjects = selectorSubjects(rule.selector)
    if (name !== COMPOSER_LAYOUT_OWNER && subjects.some((subject) => /\.(?:composer-(?:layout|prelude|foot|attachments)|board-composer(?:-stack|-wrap|__input-row|__rail|__images)|composer-status)(?![\w-])/.test(subject)) && COMPOSER_GEOMETRY.test(rule.declarations))
      forbidden.push(`${name}  ComposerLayout owns composer, rail, image/status and compact-foot tracks; remove the host spacing recipe.`)
    if (name !== COMPOSER_CONTROL_OWNER && name !== COMPOSER_LAYOUT_OWNER && subjects.some((subject) => /\.composer-controls(?:__space)?(?![\w-])/.test(subject)) && COMPOSER_GEOMETRY.test(rule.declarations))
      forbidden.push(`${name}  ComposerControls and ComposerLayout own the shared control slot and measured overlay placement.`)
    if (name !== COMPOSER_LAYOUT_OWNER && subjects.some((subject) => /\.composer-dictation(?![\w-])/.test(subject)) && /(?<![-\w])padding(?:-[a-z]+)*\s*:/.test(rule.declarations))
      forbidden.push(`${name}  The dictation overlay consumes its composer parent's control inset.`)
    if (name !== COMPOSER_PICKER_OWNER && subjects.some((subject) => /\.(?:command-picker|composer-picker-[\w-]+)(?![\w-])/.test(subject)) && COMPOSER_GEOMETRY.test(rule.declarations))
      forbidden.push(`${name}  ComposerPickerLayout owns its composer-relative frame and section, word, status and footer tracks.`)
    if (name === CSS_FILE.fieldControls && /\.arden-field.*(?:focus|aria-invalid)/.test(rule.selector) && /(?:border-color|box-shadow)\s*:/.test(rule.declarations))
      forbidden.push(`${name}  Sentence fields select resting/hover border tokens; foundation.css owns their focus and invalid state paint.`)
    if (/\.agent-chat-peek__(?:foot|attachments)(?![\w-])/.test(rule.selector))
      forbidden.push(`${name}  The retired peek composer footer and attachments recipe uses ComposerFoot and ComposerAttachments.`)
  }
}

const CONTENT_LAYOUT_OWNER = "apps/desktop/src/components/layout/content-layout.css"
const TABLE_LAYOUT_OWNER = "apps/desktop/src/components/layout/table-layout.css"
const CHART_LAYOUT_OWNER = "apps/desktop/src/components/layout/chart-layout.css"
const DIFF_LAYOUT_OWNER = "apps/desktop/src/components/layout/diff-layout.css"
const CONTENT_GEOMETRY = /(?<![-\w])(?:display|position|inset(?:-[\w-]+)?|top|right|bottom|left|padding(?:-[\w-]+)?|gap|row-gap|column-gap|grid(?:-[\w-]+)?|flex(?:-[\w-]+)?|align-[\w-]+|justify-[\w-]+|(?:min-|max-)?(?:width|height|inline-size|block-size)|overflow(?:-[xy])?|overscroll-behavior(?:-[xy])?|border-collapse|border-spacing)\s*:/
for (const path of css) {
  const name = relative(root, path)
  for (const rule of rulesOf(text(path))) {
    const subjects = selectorSubjects(rule.selector)
    if (name !== TABLE_LAYOUT_OWNER && selectorsOf(rule.selector).some((selector) => /\.(?:md-table(?:__[\w-]+|--[\w-]+)?|settings-table(?:-action)?|au-table(?:__[\w-]+)?)(?![\w-])/.test(subjectOf(selector))) && CONTENT_GEOMETRY.test(rule.declarations))
      forbidden.push(`${name}  GFM, Settings and schema-answer tables keep their distinct geometry in layout/table-layout.css; prose owns whole-block flow and table paint stays local.`)
    if ((name.endsWith("answer-ui/answer-ui.css") || name === TABLE_LAYOUT_OWNER) && /\.au-(?:controls|list|checklist|bars-panel|callout|frame|tile|option|vcard__body|image__failed|table__cell)(?![\w-])/.test(rule.selector) && /(?<![-\w])padding(?:-inline(?:-start|-end)?|-left|-right)?\s*:/.test(rule.declarations) && !/--au-inset\b/.test(rule.declarations))
      forbidden.push(`${name}  ${rule.selector}: a panel part's inline padding is var(--au-inset); no value of its own.`)
    if (name.endsWith("features/chat/answer-ui/answer-ui.css"))
      for (const declaration of rule.declarations.matchAll(/(?<![-\w])(?:padding|margin|gap|row-gap|column-gap)(?:-[a-z]+)*\s*:\s*([^;]+)/g))
        if (/(?<![-\w.])[1-9]\d*(?:\.\d+)?(?:px|rem|em)\b/.test(declaration[1].replace(/var\([^)]*\)/g, "")))
          forbidden.push(`${name}  ${rule.selector}: spacing in an answer block reads a --space token or --au-inset, never a raw length (${declaration[0].trim()}).`)
    if (name.endsWith("features/chat/answer-ui/answer-ui.css") && /!important/.test(rule.declarations) && !/\[data-snap\]/.test(rule.selector))
      forbidden.push(`${name}  ${rule.selector}: !important in an answer block; the .au-block boundary rule keeps prose rules out of parts.`)
    if (name !== TABLE_LAYOUT_OWNER && /--(?:th-hang|first-cell-pad|sort-pad-start)\s*:/.test(rule.declarations))
      forbidden.push(`${name}  Sort-button text and first-cell hang share the GFM table track in layout/table-layout.css.`)
    if (name !== CHART_LAYOUT_OWNER && subjects.some((subject) => /\.chart-(?:swatch|key(?:__label)?|legend(?:__series)?|tip(?:__(?:body|rows|row))?|plot__(?:column|ticks|axis|title))(?![\w-])/.test(subject.replace(/:not\([^)]*\)/g, ""))) && CONTENT_GEOMETRY.test(rule.declarations)) {
      const legendReset = name.endsWith("features/chat/lib/visualization.css") && rule.selector === SELECTOR.chartLegendSeries
      if (!legendReset)
        forbidden.push(`${name}  Shared chart geometry belongs to layout/chart-layout.css, injected into the sandbox beside the serialized chart/Stack recipe.`)
    }
    if (name !== CHART_LAYOUT_OWNER && /\.chart-tip__rows(?![\w-])/.test(rule.selector) && /--row-pad-inline\s*:/.test(rule.declarations))
      forbidden.push(`${name}  Chart total hairline inset belongs to the same chart layout owner in both documents.`)
    if (name.endsWith("features/chat/lib/visualization.css") && rule.selector === SELECTOR.tooltip && /(?<![-\w])(?:padding(?:-[\w-]+)?|border-radius)\s*:/.test(rule.declarations))
      forbidden.push(`${name}  Ordinary sandbox tooltip padding and radius exclude chart tips; their shell consumes the canonical popover inset and corner owners.`)
    if (name !== CONTENT_LAYOUT_OWNER && /--code-well-pad\s*:/.test(rule.declarations))
      forbidden.push(`${name}  CodeWell's padded and bare interiors have one owner in layout/content-layout.css.`)
    if (name !== CONTENT_LAYOUT_OWNER && /\.task-peek__file-content\s*>\s*\.arden-code-well(?![\w-])/.test(rule.selector))
      forbidden.push(`${name}  Task evidence selects CodeWell presentation reading; its host never retunes the well.`)
    if (name !== CONTENT_LAYOUT_OWNER && (rule.selector === SELECTOR.taskPeekSteps || /\.task-peek__steps\s*\+/.test(rule.selector)) && /(?<![-\w])margin(?:-[\w-]+)?\s*:/.test(rule.declarations))
      forbidden.push(`${name}  The Task description parent places prose and steps, including optional first and last blocks.`)
    if (name !== CONTENT_LAYOUT_OWNER && subjects.some((subject) => /\.(?:arden-code-well(?:__body|--(?:padded|capped))?|code-block(?:-copy)?)(?![\w-])/.test(subject)) && CONTENT_GEOMETRY.test(rule.declarations))
      forbidden.push(`${name}  Shared code frame/pre/cap/action geometry belongs to layout/content-layout.css; syntax, type and paint stay local.`)
    if (name !== DIFF_LAYOUT_OWNER && /\.diff-layout__[\w-]+/.test(rule.selector) && CONTENT_GEOMETRY.test(rule.declarations))
      forbidden.push(`${name}  DiffLayout owns fixed review controls, pane rhythm and raw code tracks in layout/diff-layout.css.`)
  }
}

const PAGE_EMPTY = new Set(["work-table__empty"])
for (const path of css) {
  const body = text(path)
  for (const match of body.matchAll(/\.([\w-]+__empty)\b/g))
    if (!PAGE_EMPTY.has(match[1]))
      forbidden.push(
        `${relative(root, path)}:${lineOf(body, match.index)}  .${match[1]}: an empty list is <EmptyLine> (components/ui/EmptyLine.tsx), not a new class.`
      )
}

{
  const styles = text(join(src, "design/reset.css"))
  if (!/:where\(:focus-visible\)\s*\{[^}]*outline:\s*2px solid/.test(styles)) {
    console.error("apps/desktop/src/design/reset.css  the :where(:focus-visible) safety net is missing: a focusable without a house rule would show the browser outline.")
    process.exitCode = 1
  }
}

for (const path of [...css, ...ts]) {
  const name = relative(root, path)
  if (name.endsWith("design/base.css")) continue
  const body = text(path)
  for (const match of body.matchAll(/--(ramp-(?:shadow-)?\d|surface-[1-8]\b|shadow-[678]\b)/g))
    forbidden.push(
      `${name}:${lineOf(body, match.index)}  --${match[1]} is the raw ramp: read a role token instead.`
    )
}

for (const path of [...css, ...ts]) {
  const body = text(path)
  for (const match of body.matchAll(
    /(?<![-\w])(?:(?:animation|scroll|view)-timeline(?:-[a-z]+)?|timeline-scope|(?:animation|scroll|view)Timeline(?:Name|Axis|Inset)?|timelineScope)(?![-\w])|\bnew (?:Scroll|View)Timeline\b/g
  ))
    forbidden.push(
      `${relative(root, path)}:${lineOf(body, match.index)}  a scroll-driven animation (${match[0]}) crashes the Electron 43 renderer with text selected: write the value from the scroll handler (components/ui/scrollFade.ts).`
    )
}

const KNOWN_ROW_CLASSES = new Set(["au-bars__row", "au-gallery__item", "automation-trigger-editor__row", "board-live-row", "board-queue-stack__item", "find-bar__row", "task-list-item"])
const ROW_GEOMETRY = /(?:^|[;\s])(?:min-height|height|padding(?:-[a-z-]+)?)\s*:/
const ROW_NAMED = /\.([\w-]*(?:-row|__row|-item|__item|-option|__option|-entry|__entry))(?![\w-])/g
const rowClassesSeen = new Set()
for (const path of css) {
  const name = relative(root, path)
  if (/visualization\.css$|components\/layout\/row-list\.css$|components\/layout\//.test(name)) continue
  const body = text(path)
  for (const rule of rulesOf(body)) {
    if (!ROW_GEOMETRY.test(rule.declarations)) continue
    for (const found of rule.selector.matchAll(ROW_NAMED)) {
      rowClassesSeen.add(found[1])
      if (!KNOWN_ROW_CLASSES.has(found[1]))
        forbidden.push(
          `${name}:${lineOf(body, rule.index)}  .${found[1]} draws its own row (height or padding): use the one row (ListRow, its density, or a Card of rows) instead.`
        )
    }
  }
}
for (const known of KNOWN_ROW_CLASSES)
  if (!rowClassesSeen.has(known))
    forbidden.push(`.${known} is on the row list in tooling/css-tokens.mjs but draws no row any more: remove it.`)

const HANG_OWNERS = /^apps\/desktop\/src\/(?:design\/list-performance\.css|components\/layout\/row-list\.css)/
const NEGATIVE_INLINE =
  /(?<![-\w])margin(?:-inline(?:-start|-end)?|-left|-right)?\s*:[^;{}]*(?:calc\(\s*-[^;{}]*|(?<![\w(])-(?:\d|\.\d))[^;{}]*;/g
const inlineOfShorthand = (declaration) => {
  const value = declaration.replace(/^margin\s*:\s*/, "").replace(/;$/, "").trim()
  const parts = []
  let depth = 0
  let current = ""
  for (const ch of value) {
    if (ch === PUNCTUATION.openParen) depth++
    if (ch === PUNCTUATION.closeParen) depth--
    if (/\s/.test(ch) && depth === 0) {
      if (current) parts.push(current)
      current = ""
    } else current += ch
  }
  if (current) parts.push(current)
  if (parts.length === 1) return parts
  return parts.length === 4 ? [parts[1], parts[3]] : [parts[1]]
}
const negative = (value) => /^-(?:\d|\.\d)/.test(value) || /^calc\(\s*-/.test(value) || /\/\s*-/.test(value) || /\*\s*-/.test(value)
const isNegativeInline = (declaration) => {
  const trimmed = declaration.trim()
  if (!/^margin\s*:/.test(trimmed)) return true
  return inlineOfShorthand(trimmed).some(negative)
}
const NEGATIVE_TW = /(?<![\w:[-])-m[lrxse]?-(?:\[[^\]\s]+\]|\d+(?:\.\d+)?|px)(?![-\w])/g
const hangCounts = {}
for (const path of [...css, ...ts]) {
  const name = relative(root, path)
  if (HANG_OWNERS.test(name) || LAYOUT_FOREIGN.test(name)) continue
  const body = name === FACT_SPAN_OWNER || name === FACT_LIST_OWNER
    ? rulesOf(text(path)).filter((rule) => !isFactAction(name, rule) && !isFactValueControl(name, rule) && !isFactFieldControl(name, rule)).map((rule) => rule.declarations).join("\n")
    : text(path)
  const found = path.endsWith(".css")
    ? (body.match(NEGATIVE_INLINE) ?? []).filter(isNegativeInline)
    : (body.match(NEGATIVE_TW) ?? [])
  if (found.length > 0) hangCounts[name] = found.length
}
shrinkOnly(
  { root, forbidden },
  "hangs",
  hangCounts,
  (name, now, was) =>
    `${name}  ${now} negative inline margins (baseline ${was}): a piece never moves itself out of its box. It states how far in what is seen of it stands (--hang-start / --hang-end) and its container places it (components/layout/layout.css, Hangs, from the container).`
)

const ZERO_INLINE = /(?<![-\w])margin(?:-inline(?:-start|-end)?|-left|-right)?\s*:\s*0(?:px)?(?:\s+0(?:px)?){0,3}\s*(?:!important\s*)?(?=[;}])/g
const ZERO_INLINE_TW = /(?<![\w[-])m[xlrse]?-0(?![-\w.])/g
const zeroCounts = {}
for (const path of [...css, ...ts]) {
  const name = relative(root, path)
  const found = text(path).match(path.endsWith(".css") ? ZERO_INLINE : ZERO_INLINE_TW) ?? []
  if (found.length > 0) zeroCounts[name] = found.length
}
shrinkOnly(
  { root, forbidden },
  "zero-margins",
  zeroCounts,
  (name, now, was) =>
    `${name}  ${now} zeroed inline margins (baseline ${was}): the base reset already zeroes margins, and the container's text line (components/layout/layout.css, .content-line) places each piece. Zeroing one pulls its text off that line; set only the block side if one is needed.`
)

const PANEL_ROWS_OWNER = "apps/desktop/src/components/layout/panel-rows.css"
const ROW_SCALE = /--row-(gap|column-gap|lead-size)\s*:\s*([^;]+);/g
const ROW_SCALE_NAME = {
  gap: /^var\(--row-gap-[a-z]+\)$/,
  "column-gap": /^var\(--row-column-gap-[a-z]+\)$/,
  "lead-size": /^var\(--row-lead-[a-z-]+\)$/
}
for (const path of css) {
  const name = relative(root, path)
  if (name === ROW_SCALE_OWNER) continue
  for (const [, value] of text(path).matchAll(/--menu-row-gap\s*:\s*([^;]+);/g))
    if (!ROW_SCALE_NAME.gap.test(value.trim()))
      forbidden.push(`${name}  Menu row gap selects the named ListRow gap scale, never a separate number.`)
  const body = text(path)
  const panelLeadAliases = [...body.matchAll(/--panel-lead-size\s*:\s*([^;]+);/g)]
  const panelLeadIsNamed = panelLeadAliases.length > 0 &&
    panelLeadAliases.every(([, value]) => ROW_SCALE_NAME["lead-size"].test(value.trim()))
  for (const [, kind, value] of body.matchAll(ROW_SCALE))
    if (!ROW_SCALE_NAME[kind].test(value.trim()) && !(name === PANEL_ROWS_OWNER && panelLeadIsNamed && kind === ROW_SCALE_KIND.leadSize && value.trim() === DECLARATION.varPanelLeadSize) && !(name === MENU_TRACK_OWNER && kind === ROW_SCALE_KIND.gap && value.trim() === DECLARATION.varMenuRowGap) && !(name === CSS_FILE.composerPicker && ((kind === ROW_SCALE_KIND.gap && value.trim() === DECLARATION.varComposerPickerRowGap) || (kind === ROW_SCALE_KIND.leadSize && value.trim() === DECLARATION.varComposerPickerRowLead))))
      forbidden.push(
        `${name}  --row-${kind}: ${value.trim()}: a row's ${kind.replace("-", " ")} is one of the names in components/layout/row-list.css (the row scale), never a number.`
      )
}

}
