import { readFileSync, readdirSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { rulesOf, selectorsOf, shrinkOnly, subjectOf } from "./css-audit.mjs"
import { countSpacingReaches } from "./css-reach.mjs"
import { SELECTOR, DECLARATION, CSS_FILE } from "./css-token-values.mjs"
import { isRowHairline, FACT_SPAN_OWNER, FACT_LIST_OWNER, isFactValueControl, isFactFieldControl, isMailFactsPlacement, isFactAction, ROW_SCALE_OWNER } from "./css-token-owners.mjs"



export const checkReachAndRows = ({ root, src, css, text, forbidden, selectorSubjects }) => {
const reachCounts = countSpacingReaches({
  css,
  root,
  text,
  rowScaleOwner: ROW_SCALE_OWNER,
  reservedPlacement: (name, rule) =>
    isFactAction(name, rule) ||
    isFactValueControl(name, rule) ||
    isFactFieldControl(name, rule) ||
    isMailFactsPlacement(name, rule)
})
shrinkOnly(
  { root, forbidden },
  "reach",
  reachCounts,
  (name, now, was) =>
    `${name}  ${now} spacing declarations reach into a shared piece from outside its stylesheet (baseline ${was}): the piece places and spaces itself; add the size to the piece, never retune it from another file.`
)

for (const path of css) {
  const name = relative(root, path)
  for (const rule of rulesOf(text(path))) {
    if (isFactAction(name, rule)) {
      const declarations = rule.declarations.split(";").map((declaration) => declaration.trim()).filter(Boolean)
      if (declarations.some((declaration) => !/^(?:justify-self\s*:\s*start|margin-inline-start\s*:\s*calc\(-1 \* var\(--hang-start\) \* var\(--hang-ink\)\))$/.test(declaration)))
        forbidden.push(`${name}  FactSpan only places an action by Button's published ink metric; padding, paint and fixed offsets belong to Button.`)
    }
    if (isFactValueControl(name, rule)) {
      const declarations = rule.declarations.split(";").map((declaration) => declaration.trim()).filter(Boolean)
      if (declarations.some((declaration) => !/^(?:flex\s*:\s*1|min-width\s*:\s*0|justify-content\s*:\s*flex-start|font\s*:\s*inherit|color\s*:\s*inherit|margin-inline-start\s*:\s*calc\(-1 \* var\(--hang-start\) \* var\(--hang-ink\)\))$/.test(declaration)))
        forbidden.push(`${name}  FactValue places Button by its published ink metric and inherits fact type; Button owns its shape and interior.`)
    }
    if (isFactFieldControl(name, rule)) {
      const declarations = rule.declarations.split(";").map((declaration) => declaration.trim()).filter(Boolean)
      if (declarations.some((declaration) => !/^(?:flex\s*:\s*1|min-width\s*:\s*0|margin-inline-start\s*:\s*calc\(-1 \* var\(--hang-start\)\))$/.test(declaration)))
        forbidden.push(`${name}  FactField places its filled editor by the field's published border-and-padding metric, never a guessed offset.`)
    }
    if (isMailFactsPlacement(name, rule) && rule.declarations.trim() !== DECLARATION.paddingBlockSpaceStep)
      forbidden.push(`${name}  mail's parent places recipients between siblings; fact tracks and control interiors belong to their owners.`)
    if (name !== FACT_LIST_OWNER && !isMailFactsPlacement(name, rule) && selectorsOf(rule.selector).some((selector) =>
      /\.(?:fact-list|fact|fact__(?:lead|key)|fact-(?:field|value))(?![\w-])/.test(selector) &&
      /(?:\.(?:fact-list|fact|fact__(?:lead|key)|fact-(?:field|value))(?![\w-])|\b(?:dt|dd)\b)/.test(subjectOf(selector))
    ) && /(?<![-\w])(?:display|grid(?:-[a-z]+)*|flex(?:-[a-z]+)*|padding(?:-[a-z]+)*|margin(?:-[a-z]+)*|gap|row-gap|column-gap|(?:min-|max-)?(?:width|height)|--fact-[\w-]+)\s*:/.test(rule.declarations))
      forbidden.push(`${name}  fact columns, rows, depth and value lanes belong to components/layout/fact-list.css; parents place the list as a whole.`)
    if (name === FACT_LIST_OWNER && /\.fact\.list-row(?![\w-])/.test(rule.selector) && /grid-template-columns\s*:/.test(rule.declarations) && !/grid-template-columns\s*:\s*subgrid\s*;/.test(rule.declarations))
      forbidden.push(`${name}  document facts consume their parent's subgrid; never repeat a fixed or guessed label track per row.`)
    if (name === FACT_LIST_OWNER && rule.selector.trim() === SELECTOR.factListDataLayoutDocument && /display\s*:\s*flex\s*;/.test(rule.declarations))
      forbidden.push(`${name}  document FactList retains the common content-aware parent grid; rows and add/editor spans inherit its real tracks.`)
    if (/\.wiki-rename-sheet__body(?![\w-])/.test(rule.selector))
      forbidden.push(`${name}  rename request/review sibling spacing uses the shared Stack lg contract; do not restore a sheet-specific recipe.`)
    if (/\.(?:approval-mail__recipients|approval-edit__(?:facts|value))(?![\w-])/.test(rule.selector))
      forbidden.push(`${name}  retired fact placement/control recipe; use ApprovalFacts, the mail parent and FactValue with shared Button metrics.`)
    if (/\.(?:mw-prose|doc-prop-(?:editable|edit-input|value|content))(?![\w-])/.test(rule.selector))
      forbidden.push(`${name}  retired document recipe; ReadingDocument, document FactList, canonical Input and shared typeset own these roles.`)
    if (name !== CSS_FILE.foundation && /\.arden-field-host(?![\w-])/.test(rule.selector) && /(?:border(?:-[\w-]+)?|box-shadow|background(?:-[\w-]+)?)\s*:/.test(rule.declarations) && name !== CSS_FILE.rowList)
      forbidden.push(`${name}  structural field paint belongs to the same foundation owner as Input.`)
    if (/\.doc-props(?![\w-])/.test(rule.selector) && /(?<![-\w])(?:margin|padding)(?:-[a-z]+)*\s*:/.test(rule.declarations))
      forbidden.push(`${name}  ReadingDocument owns the metadata/body relationship; Properties has no external margin or padding correction.`)
    if (/\.(?:fact-list__span|doc-prop-add)(?![\w-])/.test(rule.selector))
      forbidden.push(`${name}  retired facts span/action recipe; use FactSpan and Button.`)
    if (name !== FACT_SPAN_OWNER && /\.layout-fact-span(?:--[\w-]+)?(?![\w-])/.test(rule.selector))
      forbidden.push(`${name}  facts span layout belongs to components/layout/fact-span.css; use FactSpan.`)
  }
}

const QUOTE_OWNER = "apps/desktop/src/components/layout/reply-line.css"
const MESSAGE_BOX_OWNER = "apps/desktop/src/components/layout/message-box.css"
const QUOTE_GEOMETRY = /(?<![-\w])(?:display|font(?:-[a-z]+)*|line-height|flex(?:-[a-z]+)*|contain|(?:min-|max-)?(?:inline-size|block-size|width|height)|padding(?:-[a-z]+)*|margin(?:-[a-z]+)*|gap|row-gap|column-gap)\s*:/
for (const path of css) {
  const name = relative(root, path)
  for (const rule of rulesOf(text(path))) {
    if (
      name !== MESSAGE_BOX_OWNER &&
      selectorsOf(rule.selector).some(
        (selector) => /\.layout-message-box(?![\w-])/.test(selector) || selector.trim() === SELECTOR.boardMessage
      ) &&
      QUOTE_GEOMETRY.test(rule.declarations)
    )
      forbidden.push(`${name}  message measure belongs to components/layout/message-box.css; use MessageBox.`)
    if (
      name !== QUOTE_OWNER &&
      selectorSubjects(rule.selector).some((subject) => /\.(?:layout-reply-line|layout-reply-count)(?:__[\w-]+)?(?![\w-])/.test(subject)) &&
      QUOTE_GEOMETRY.test(rule.declarations)
    )
      forbidden.push(`${name}  reply line layout belongs to components/layout/reply-line.css; use ReplyLine and let MessageBox place it.`)
  }
}

const MESSAGE_CONTENT_OWNER = "apps/desktop/src/components/layout/message-content.css"
const TRANSCRIPT_LAYOUT_OWNER = "apps/desktop/src/components/layout/transcript.css"
const AUTHORED_ROWS_OWNER = "apps/desktop/src/components/layout/authored-rows.css"
const TRANSCRIPT_SPACING = /(?<![-\w])(?:padding|margin|gap|row-gap|column-gap)(?:-[a-z]+)*\s*:/
for (const path of css) {
  const name = relative(root, path)
  for (const rule of rulesOf(text(path))) {
    const subjects = selectorSubjects(rule.selector)
    if (name !== MESSAGE_CONTENT_OWNER && subjects.some((subject) => /(?:\.(?:board-user__(?:content|recipe)|layout-message-bubble)(?![\w-])|\[data-(?:message-(?:content|bubble)|bubble-label))/.test(subject)) && QUOTE_GEOMETRY.test(rule.declarations))
      forbidden.push(`${name}  MessageContent/Bubble own closed content, compact and label geometry in layout/message-content.css.`)
    if (name !== MESSAGE_CONTENT_OWNER && subjects.some((subject) => /\.board-(?:user|assistant)__bubble(?![\w-])/.test(subject)) && /(?<![-\w])(?:padding|margin|gap|row-gap|column-gap|max-inline-size|max-width)(?:-[a-z]+)*\s*:/.test(rule.declarations))
      forbidden.push(`${name}  Bubble keeps its independent card text track and closed block inset; delete feature padding or measure overrides.`)
    if (name !== TRANSCRIPT_LAYOUT_OWNER && /--phase-gap\s*:/.test(rule.declarations))
      forbidden.push(`${name}  Transcript phases and report reactions share the phase-gap owner in layout/transcript.css.`)
    if (name !== TRANSCRIPT_LAYOUT_OWNER && subjects.some((subject) => /\.(?:board-(?:phase|turn|work-outcome|assistant__content)|ask-timeline|chat-proposals)(?![\w-])/.test(subject)) && TRANSCRIPT_SPACING.test(rule.declarations))
      forbidden.push(`${name}  Transcript parents own phase/turn/timeline/proposal/outcome surroundings in layout/transcript.css.`)
    if (name !== TRANSCRIPT_LAYOUT_OWNER && subjects.some((subject) => /\.ask-stack(?![\w-])/.test(subject)) && /(?<![-\w])margin(?:-[a-z]+)*\s*:/.test(rule.declarations))
      forbidden.push(`${name}  AskStack has no outside margin; the actual timeline, phase or history parent places it.`)
    if (name === QUOTE_OWNER && /(?<![-\w])margin(?:-[a-z]+)*\s*:\s*(?!0(?:px)?\s*;)/.test(rule.declarations))
      forbidden.push(`${name}  ReplyLine owns its inset only; MessageBox places it above and below the message.`)
    if (name !== AUTHORED_ROWS_OWNER && subjects.some((subject) => /\.inline-rows(?![\w-])/.test(subject)) && QUOTE_GEOMETRY.test(rule.declarations))
      forbidden.push(`${name}  Authored row frame geometry belongs to layout/authored-rows.css; prose and structured parents own surrounding flow.`)
    if (/\.(?:board-report-run|board-user__content--end|agent-chat-peek__bubble)(?![\w-])|\[data-brief(?:[=\]])/.test(rule.selector))
      forbidden.push(`${name}  Retired transcript role recipes use closed MessageContent/Bubble roles and the actual transcript parents.`)
  }
}

const SETTLED_WIDTH_OWNER = "apps/desktop/src/components/layout/card-layout.css"
const ANSWERED_WIDTH_OWNER = "apps/desktop/src/components/ui/ask.css"
for (const path of css) {
  const name = relative(root, path)
  for (const rule of rulesOf(text(path))) {
    if (!/\.(?:settled-card|answered-question)(?![\w-])/.test(rule.selector)) continue
    for (const declaration of rule.declarations.matchAll(/(?<![-\w])((?:min-|max-)?(?:inline-size|width))\s*:\s*([^;]+)/g)) {
      const permitted = (name === SETTLED_WIDTH_OWNER && rule.selector === SELECTOR.settledCard && (
          (declaration[1] === DECLARATION.inlineSize && declaration[2].trim() === DECLARATION.fitContent) ||
          (declaration[1] === DECLARATION.maxInlineSize && declaration[2].trim() === DECLARATION.varBubbleMeasure)
        )) ||
        (name === ANSWERED_WIDTH_OWNER && rule.selector === SELECTOR.answeredQuestion && (
          (declaration[1] === DECLARATION.inlineSize && declaration[2].trim() === DECLARATION.fitContent) ||
          (declaration[1] === DECLARATION.maxInlineSize && declaration[2].trim() === DECLARATION.v100)
        ))
      if (!permitted)
        forbidden.push(`${name}  SettledCard alone fits content to the responsive chat measure; delete settled-card or answered-question width overrides.`)
    }
  }
}

const PICKER_LAYOUT_OWNER = "apps/desktop/src/components/layout/picker-layout.css"
const pickerLayoutSelectors = new Set([
  '[data-picker-layout]',
  '[data-picker-layout="palette"]',
  '[data-picker-layout="catalog"]',
  '.picker-layout__search',
  '.picker-layout__search-line',
  '[data-picker-layout="palette"] .picker-layout__search-line',
  '[data-picker-layout="palette"] .picker-layout__search-line > input',
  '[data-picker-layout="palette"] .picker-layout__search > .arden-field-shell',
  '.picker-layout__results',
  '.picker-layout__heading',
  '[data-picker-layout="catalog"] .picker-layout__heading',
  '[data-palette-kind="detailed"]',
  '.command-palette__group [cmdk-group-items]',
  '[data-picker-layout="catalog"] .picker-layout__search',
  '.model-picker__group:not(:last-child)',
  '[data-picker-layout="catalog"] .composer-effort',
  '[data-picker-layout="catalog"] .composer-effort::before',
  '[data-picker-layout="catalog"] .composer-effort__head',
  '[data-picker-layout="catalog"] .composer-effort__head > .composer-effort__reset',
  '[data-picker-layout="catalog"] .composer-effort__scale',
  '.palette-breadcrumbs, .palette-breadcrumbs__item',
  '.palette-breadcrumbs__control',
  '.palette-breadcrumbs__separator',
  '[data-picker-layout="catalog"] .picker-layout__search input',
  '.model-picker__group'
])
const pickerLayoutSeen = new Set()
for (const path of css) {
  const name = relative(root, path)
  for (const rule of rulesOf(text(path))) {
    const selector = rule.selector.replace(/\s+/g, " ").trim()
    const pickerRole = /\.(?:palette(?![\w-])|picker-layout__[\w-]+|palette-breadcrumbs(?:__[\w-]+)?|model-picker__(?:search|group(?:-label)?|model-list|model-menu|popup)|composer-effort(?:__(?:head|scale))?|command-palette__(?:search(?:-inner)?|results|heading|group)|memory-switcher(?:__(?:query|results|row))?)(?![\w-])|\[data-(?:picker-layout|palette-kind)/.test(selector)
    const layout = /(?:^|[;\s])(?:padding(?:-[\w-]+)?|margin(?:-[\w-]+)?|gap|row-gap|column-gap|border-radius|--(?:picker-[\w-]+|surface-inset))\s*:/.test(rule.declarations) || (/\.composer-effort(?:::before|__head|__scale)?(?![\w-])/.test(selector) && /(?:^|[;\s])(?:position|display|inset(?:-[\w-]+)?|left|right|align-items|justify-content)\s*:/.test(rule.declarations))
    if (!pickerRole || !layout) continue
    const rowOwner = name === ROW_SCALE_OWNER && [
      '[data-picker-layout] .list-row',
      '[data-picker-layout="palette"] .list-row'
    ].includes(selector)
    const parentOwner = name === PICKER_LAYOUT_OWNER && pickerLayoutSelectors.has(selector) && !pickerLayoutSeen.has(selector)
    if (!rowOwner && !parentOwner)
      forbidden.push(`${name}  Picker search/list/heading/crumb spacing has one declared owner in components/layout/picker-layout.css; delete the competing recipe.`)
    if (name === PICKER_LAYOUT_OWNER) pickerLayoutSeen.add(selector)
  }
}

const NAVIGATION_OWNER = "apps/desktop/src/components/layout/navigation.css"
const SELECTION_OWNER = "apps/desktop/src/components/layout/selection-track.css"
const CORNERS_OWNER = "apps/desktop/src/components/layout/corners.css"
const retiredNavigation = /\.(?:task-menu__view|space-peek__view|settings-nav-(?:row|highlight|group(?:-label)?)|browser-preview__task|settings-page-frame|automation-workspace__detail-swap|mw-ctx-link-content|chat-terminal__toolbar)(?![\w-])/
for (const path of css) {
  const name = relative(root, path)
  for (const rule of rulesOf(text(path))) {
    const selector = rule.selector.replace(/\s+/g, " ").trim()
    if (retiredNavigation.test(selector))
      forbidden.push(`${name}  Retired navigation geometry belongs to the closed NestedViews, Tabs, TabPanels and Toolbar roles.`)
    if (name !== NAVIGATION_OWNER && /\[data-(?:nested-kind|tab-panel-size|tabs-overflow|chrome)\s*=/.test(selector))
      forbidden.push(`${name}  Closed navigation placement modes have one owner in components/layout/navigation.css.`)
    if (/\.browser-pane__chrome(?![\w-])/.test(selector) && /(?:^|[;\s])padding\s*:/.test(rule.declarations))
      forbidden.push(`${name}  Browser chrome's ordinary perimeter is Toolbar chrome=browser; keep only window-relative host adjustments.`)
    if (name !== SELECTION_OWNER && /\.arden-tab-indicator(?![\w-])/.test(selector) && /(?:^|[;\s])(?:position|top|left|right|bottom|inset(?:-[\w-]+)?|width|height)\s*:/.test(rule.declarations))
      forbidden.push(`${name}  Selection-fill positioning and dimensions belong to the shared React indicator and layout/selection-track.css.`)
    if (name !== SELECTION_OWNER && /--selection-(?:track-[\w-]+|fill-radius)\s*:/.test(rule.declarations))
      forbidden.push(`${name}  Selection tracks publish their actual inset and gap once in layout/selection-track.css.`)
    if (name !== CORNERS_OWNER && /--r-control-fill\s*:/.test(rule.declarations))
      forbidden.push(`${name}  The coupled control-fill corner is published once by layout/corners.css.`)
    if (name !== SELECTION_OWNER && /\.mw-instrument(?:s|-items)?(?![\w-])/.test(selector) && /(?:^|[;\s])(?:padding(?:-[\w-]+)?|gap|border-radius|clip-path)\s*:/.test(rule.declarations))
      forbidden.push(`${name}  Memory's mixed selection capsule consumes the shared selection track; feature CSS keeps placement and state paint.`)
    if (name !== NAVIGATION_OWNER && /\.release-changelog(?:__(?:title|body|release|notes))?(?![\w-])/.test(selector) && /(?:^|[;\s])(?:padding(?:-[\w-]+)?|--changelog-[\w-]+|--row-pad-inline)\s*:/.test(rule.declarations))
      forbidden.push(`${name}  Changelog title, list and release names consume one parent text track in layout/navigation.css.`)
  }
}

const RAIL_LIST_OWNER = "apps/desktop/src/components/layout/rail-list.css"
const RAIL_SECTION_OWNER = "apps/desktop/src/components/layout/layout.css"
const retiredRail = /\.(?:workspace-rail__session-group|workspace-rail__section-header|workspace-rail__section-title|sidebar-place__section|sidebar-place__fold(?:-body|-count)?|automation-rail__results|memory-search__results|space-switcher(?:__[\w-]+)?|sidebar-place__(?:head|title)|memory-(?:kids|tree)|memory-place__(?:bar|content)|memory-notebook__notes|automations-(?:pill|search)|automation-rail__(?:hint|loading)|memory-search__hint|spaces-find|spaces)(?![\w-])/
for (const path of css) {
  const name = relative(root, path)
  for (const rule of rulesOf(text(path))) {
    if (retiredRail.test(rule.selector))
      forbidden.push(`${name}  Retired rail layout recipe; use RailList or Section variant=rail.`)
    if (name !== RAIL_LIST_OWNER && name !== CSS_FILE.railNotifications && name !== CSS_FILE.controlMetrics && /--rail-(?:depth|tree-|row-|fill-|lead-|label-|text-|end-)[\w-]*\s*:|\.(?:rail-place-head|rail-content|rail-tree|rail-note|rail-actions|rail-track-row)(?![\w-])/.test(`${rule.selector} { ${rule.declarations}`))
      forbidden.push(`${name}  Rail tracks, semantic depth and place/tree anatomy belong to components/layout/rail-list.css.`)
    if (name !== RAIL_LIST_OWNER && !isRowHairline(name, rule) && /\.(?:workspace-rail__(?:nav-row|session|session-mark|footer|app-trigger|scroll)|spaces-pinned|memory-(?:row|note))(?![\w-])/.test(rule.selector) && /(?:^|[;\s])(?:padding(?:-[a-z-]+)?|margin(?:-[a-z-]+)?|gap|row-gap|column-gap|grid-template-columns|height|min-height|width|place-items)\s*:/.test(rule.declarations))
      forbidden.push(`${name}  Rail and tree placement has one parent owner in components/layout/rail-list.css; keep only paint/state in hosts.`)
    if (name !== RAIL_LIST_OWNER && /\.rail-list(?![\w-])/.test(rule.selector))
      forbidden.push(`${name}  RailList geometry belongs to components/layout/rail-list.css.`)
    if (name !== RAIL_SECTION_OWNER && name !== RAIL_LIST_OWNER && /\.layout-section\[data-variant=["']rail["']\]/.test(rule.selector))
      forbidden.push(`${name}  Rail section geometry belongs to components/layout/layout.css.`)
  }
}
}
