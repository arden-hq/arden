import { readFileSync, readdirSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { FEATURE_CSS, LAYOUT_FOREIGN, reportLayoutBudgets, reportTokenReferences, rulesOf, selectorsOf, shrinkOnly, subjectOf } from "./css-audit.mjs"
import { countSpacingReaches, popoverContainmentProblems, popoverRecipeProblems, rowReachProblems } from "./css-reach.mjs"

const root = resolve(import.meta.dirname, ".."), src = join(root, "apps/desktop/src")
const files = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? files(path) : [path]
  })

const all = files(src)
const css = all.filter((path) => path.endsWith(".css"))
const ts = all.filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path))
const text = (path) => readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "")
const lineOf = (body, index) => body.slice(0, index).split("\n").length
await reportTokenReferences({ css, ts, text, lineOf, src, root })

const KNOWN_PILL_CLASSES = new Set([
  "automations-pill",
  "chat-pages-pill",
  "chat-pill",
  "choice-pills",
  "computer-activity-badge",
  "fact-stamp",
  "recipe-pills",
  "update-pill"
])
const forbidden = []
const selectorSubjects = (selector) => selectorsOf(selector).map((part) => subjectOf(part, { conditions: true }))

const contentStructure = /\.(?:layout-(?:section(?:__[\w-]+)?|card(?:-block)?|stack|links))(?![\w-])/
const surfaceStructure = /\.(?:surface-page|surface-head(?:__[\w-]+)?|layout-body|surface-nav|layout-foot)(?![\w-])/
const surfaceGeometry = /(?:^|[;\s])(?:padding(?:-[\w-]+)?|margin(?:-[\w-]+)?|gap|row-gap|column-gap|(?:min-|max-)?(?:width|height)|display|grid(?:-[\w-]+)?|border-radius|--(?:page-[\w-]+|head-[\w-]+|line-(?:end-min|inset-end|pad-[\w-]+)|surface-inset|text-inset|content-gutter|diff-inset))\s*:/
const ROW_HAIRLINES_OWNER = "apps/desktop/src/components/layout/row-hairlines.css"
const isRowHairline = (name, rule) =>
  name === ROW_HAIRLINES_OWNER && rule.selector.startsWith(":where(") &&
  rule.selector.includes(".row-list--hairlines") && rule.selector.endsWith(")::before")
const MENU_TRACK_OWNER = "apps/desktop/src/components/layout/menu-item.css"

for (const path of css) {
  const name = relative(root, path); forbidden.push(...popoverContainmentProblems(name, text(path))); if (/var\(--shadow-[123]\),\s*var\(--field-halo\)/.test(text(path))) forbidden.push(`${name}  a bordered field takes --field-bg and --field-shadow; a raised shadow on a field leaves only its outline in dark theme.`)
  if (/corner-shape\s*:|--corner-(?:k|superellipse)\b|squircle/.test(text(path)))
    forbidden.push(`${name}  retired squircle rendering; use the shared round/square radius contract.`)
  if (!name.endsWith("visualization.css")) {
    const raw = text(path)
    for (const match of raw.matchAll(/prefers-reduced-motion/g))
      forbidden.push(
        `${name}:${lineOf(raw, match.index)}  reduced motion is read from the OS alone: write :where(:root[data-reduce-motion="true"]) { … } (or "false" for the no-preference case), which is the app setting or the OS.`
      )
  }
  if (name.endsWith("visualization.css")) continue
  const body = text(path)
  const where = (index) => `${name}:${lineOf(body, index)}`
  for (const rule of rulesOf(body)) {
    const whenFieldReset = name === "apps/desktop/src/features/chat/chat.css" && rule.selector === ".approval-edit__when-trigger" && rule.declarations.match(/--menu-row-(?:inset|gap)\s*:[^;]+;/g)?.join("") === "--menu-row-inset: 0px;"
    if (name !== MENU_TRACK_OWNER && /--menu-row-(?:inset|gap)\s*:/.test(rule.declarations) && !whenFieldReset)
      forbidden.push(`${where(rule.index)}  Menu content tracks belong to layout/menu-item.css; only the approval field parent resets its already-inset child track.`)
    if (/\.menu-row(?![\w-])/.test(rule.selector) && /\.inline-edit-host(?![\w-])/.test(rule.selector))
      forbidden.push(`${where(rule.index)}  The unused menu rename recipe is retired; menu fields retain their own caret and payload layout.`)
    if (name !== MENU_TRACK_OWNER && selectorSubjects(rule.selector).some((subject) => /\.arden-context-menu__label(?![\w-])/.test(subject)))
      forbidden.push(`${where(rule.index)}  MenuHeading consumes the menu parent's content track in layout/menu-item.css; field parents inset their own group.`)
    if (name !== MENU_TRACK_OWNER && selectorsOf(rule.selector).some((selector) => /\.menu-row(?![\w-])/.test(subjectOf(selector))) && /(?:^|[;\s])(?:padding(?:-[\w-]+)?|gap|row-gap|column-gap|--row-(?:pad-inline|gap))\s*:/.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  Menu row inset and column gap consume the shared menu parent, never a feature reach-in.`)
    if (selectorSubjects(rule.selector).some((subject) => /\.object-preview(?:__body)?(?![\w-])/.test(subject)) && /(?:^|[;\s])(?:padding(?:-[\w-]+)?|--surface-inset)\s*:/.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  usePreview consumes AnchoredPopover's default shell inset; its body owns grid rhythm, not a second perimeter.`)
    if (/\.(?:rule-pick-error|board-redirect__error|proposal-offer__note|feedback-panel__body|first-run__col|service-fail__col|home-offer-card__start)(?![\w-])/.test(rule.selector))
      forbidden.push(`${where(rule.index)}  Retired notice and special-parent recipes use InlineError and the closed layout owners.`)
    if (name !== "apps/desktop/src/components/layout/transcript.css" && /\.board-error-message__(?:actions|detail-slot)(?![\w-])/.test(rule.selector) && /(?<![-\w])(?:padding|margin|gap|row-gap|column-gap)(?:-[\w-]+)?\s*:/.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  ErrorMessage retains its rich alert role; its actual action/detail parent geometry belongs to layout/transcript.css.`)
    const specialGeometry = /(?:^|[;\s])(?:padding(?:-[\w-]+)?|margin(?:-[\w-]+)?|gap|row-gap|column-gap|(?:min-|max-)?(?:width|height)|display|grid(?:-[\w-]+)?)\s*:/
    const specialParents = [
      ["feedback-layout.css", /\.(?:feedback-body|note-card-layout(?:__[\w-]+)?|note-content-layout(?:__[\w-]+)?)(?![\w-])/],
      ["status-layout.css", /\.(?:service-status-column|recovery-(?:place|panel(?:__[\w-]+)?))(?![\w-])/],
      ["onboarding-layout.css", /\.(?:first-run-column|tour-(?:panel|text)-layout)(?![\w-])/],
      ["problem-report-layout.css", /\.problem-report-layout(?![\w-])/],
      ["home-layout.css", /\.home-(?:room|offer)-layout(?![\w-])/],
      ["notice-slot.css", /\.notice-slot(?![\w-])/],
      ["empty-message.css", /\.(?:empty-message-layout(?:__[\w-]+)?|placeholder-layout(?:__[\w-]+)?)(?![\w-])/],
      ["toast-layout.css", /\.arden-toast(?:__(?:body|head|lane|close|status|description|title))?(?![\w-])/],
      ["split-action.css", /\.split-action(?![\w-])/]
    ]
    for (const [owner, role] of specialParents)
      if (name !== `apps/desktop/src/components/layout/${owner}` && specialGeometry.test(rule.declarations) && selectorSubjects(rule.selector).some((subject) => role.test(subject)))
        forbidden.push(`${where(rule.index)}  Special-parent geometry belongs to components/layout/${owner}; retain only intrinsic paint at callers.`)
    const fieldControlOwner = "apps/desktop/src/components/layout/field-controls.css"
    if (name !== fieldControlOwner && selectorSubjects(rule.selector).some((subject) => /^\.arden-field-group(?:\[[^\]]+\])*$/.test(subject)) && /(?:^|[;\s])(?:display|gap|row-gap|column-gap)\s*:/.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  FieldGroup's sibling rhythm belongs to layout/field-controls.css; native field interiors retain their canonical owner.`)
    const checkboxRowOwner = "apps/desktop/src/components/layout/checkbox-rows.css"
    if (/\.(?:automation-detail__title|automation-trigger-editor__(?:number|time|days|day)|space-look__colours|problem-sheet__(?:items|t|d|log))(?![\w-])/.test(rule.selector))
      forbidden.push(`${where(rule.index)}  Retired field/choice recipes use EditableTitle, Input/Select sentence appearances, MultiChoiceGroup, Swatches and CheckboxRows.`)
    if (name !== fieldControlOwner && /\.automation-trigger-editor__row[^,{]*\.arden-field(?![\w-])/.test(rule.selector))
      forbidden.push(`${where(rule.index)}  Sentence fields use Input/Select appearances; the trigger parent never changes field padding or width.`)
    if (name !== checkboxRowOwner && name !== "apps/desktop/src/components/layout/row-hairlines.css" && /\.(?:checkbox-row(?:__[\w-]+)?|checkbox-rows(?:__[\w-]+)?)(?![\w-])/.test(rule.selector) && surfaceGeometry.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  CheckboxRows owns first-line, detail, end and preview geometry; callers retain payload paint.`)
    if (name !== "apps/desktop/src/design/foundation.css" && /\.arden-checkbox(?![\w-])/.test(rule.selector) && /(?:padding|margin|inset)(?:-[\w-]+)?\s*:/.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  A checkbox beside text uses CheckboxRow first-line alignment, never a child offset.`)
    if (name !== "apps/desktop/src/components/layout/multi-choice.css" && /\.multi-choice(?:__[\w-]+)?(?![\w-])/.test(rule.selector) && surfaceGeometry.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  MultiChoiceGroup owns independent toggle placement and intrinsic compact option geometry.`)
    if (name !== "apps/desktop/src/components/layout/layout.css" && /\.editable-title(?![\w-])/.test(rule.selector) && surfaceGeometry.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  EditableTitle and SurfaceHead share the title fill/text track in layout.css.`)
    if (/--swatch-gap\s*:/.test(rule.declarations) || (name !== "apps/desktop/src/components/ui/swatches.css" && /--swatch-(?:size|shadow)\s*:/.test(rule.declarations)))
      forbidden.push(`${where(rule.index)}  Swatches owns closed size and outlined paint; callers cannot retune its gap, size or shadow.`)
    if (name !== "apps/desktop/src/components/layout/control-metrics.css" && /--inline-edit-title-inset\s*:/.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  Editable page-title inset has one intrinsic metric in control-metrics.css.`)
    if (/\.(?:ask-block__quiet|automation-trigger-editor__(?:only-if-add|condition-add)|browser-pane__takeover|hand-note__(?:primary|inline)|inbox-row__dismiss--word)(?![\w-])/.test(rule.selector))
      forbidden.push(`${where(rule.index)}  Retired ordinary-action recipes use Button's closed roles; their parents own placement.`)
    if (name !== "apps/desktop/src/components/layout/control-metrics.css" && /--control-lane-(?:inline|row)-(?:width|height|glyph)\s*:/.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  Compact icon-lane geometry has one owner, control-metrics.css.`)
    const rowRoleGeometry = /(?:^|[;\s])(?:display|grid(?:-[\w-]+)?|flex(?:-[\w-]+)?|align(?:-[\w-]+)?|justify(?:-[\w-]+)?|padding(?:-[\w-]+)?|margin(?:-[\w-]+)?|gap|row-gap|column-gap|(?:min-|max-)?(?:width|height))\s*:/
    const rowRoleOwners = [
      ["apps/desktop/src/components/layout/process-table.css", /\.(?:process-table(?:__[\w-]+)?|processes-(?:row(?:--[\w-]+)?|name|detail-header|empty))(?![\w-])/],
      ["apps/desktop/src/components/layout/reference-list.css", /\.(?:reference-(?:list|row|group)(?:__[\w-]+)?|history-(?:rows|row)(?:__[\w-]+)?)(?![\w-])/],
      ["apps/desktop/src/components/layout/setup-rows.css", /\.automation-setup(?:[\w-]*|__[\w-]+)(?![\w-])/],
      ["apps/desktop/src/components/layout/work-list.css", /\.(?:work-list|work-table__(?:row|cell-main|main|cell-state))(?![\w-])/],
      ["apps/desktop/src/components/layout/task-state.css", /\.task-state(?![\w-])/]
    ]
    for (const [owner, role] of rowRoleOwners)
      if (name !== owner && rowRoleGeometry.test(rule.declarations) && selectorSubjects(rule.selector).some((subject) => role.test(subject)))
        forbidden.push(`${where(rule.index)}  Collection tracks and row geometry belong to ${owner}; keep host paint and payload typography separate.`)
    forbidden.push(...rowReachProblems(name, rule, where(rule.index), selectorSubjects(rule.selector)), ...popoverRecipeProblems(name, rule, where(rule.index), selectorSubjects(rule.selector)))
    if (/\.(?:mw-lk-(?:row|body|title|sub|summary)|mw-bl-(?:group|title)|mw-rec(?:s(?:-more)?)?|processes-(?:modal|columns|scroll|footer)|automation-setup-add__label)(?![\w-])/.test(rule.selector))
      forbidden.push(`${where(rule.index)}  Retired raw collection recipes use ReferenceList, HistoryRows, ProcessTable or SetupRows.`)
    if (/\.(?:settings-(?:setting-row|sub-row|sub-hint|drow|thead|archive-actions|event-automations|recipe--off)|model-(?:pair|reindex(?:-bar)?)|task-peek__(?:agents-title|file(?:-row|-name)?))(?![\w-])/.test(rule.selector))
      forbidden.push(`${where(rule.index)}  Retired Settings/Panel row anatomy belongs to SettingsRows and PanelRows; use their closed slots.`)
    if (!name.includes("components/layout/") && /(?:\.(?:panel-list(?:__[\w-]+)?|panel-rows|setting-row(?:-(?:hint|actions)|__progress)|setting-data-head)(?![\w-])|\[data-settings-row)/.test(rule.selector) && surfaceGeometry.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  SettingsRows and PanelRows own their row, title, hint, action and scroll tracks in components/layout.`)
    if (/(?:--end-text-pad|--icon-button-bearing)\s*:|\.task-peek__copy(?![\w-])/.test(`${rule.selector} { ${rule.declarations}`))
      forbidden.push(`${where(rule.index)}  Retired end padding, glyph bearing and dated Copy recipes belong to control-metrics.css and Button textRole metadata.`)
    if (name !== "apps/desktop/src/components/layout/control-metrics.css" && /--(?:control-glyph-bearing|row-glyph-bearing|control-bearing-(?:four|six)|button-pad-inline-(?:sm|metadata))\s*:/.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  Intrinsic text padding and the glyph-bearing mapping have one owner, components/layout/control-metrics.css; parents consume its metrics.`)
    if (name !== "apps/desktop/src/design/base.css" && /--glyph-bearing\s*:/.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  The default glyph bearing belongs to design/base.css; control-metrics.css selects each mark's actual bearing.`)
    if (name !== "apps/desktop/src/design/foundation.css" && /--(?:hang-bearing-(?:start|end)|field-(?:border-inset|text-inset-start))\s*:/.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  Field interiors and Button ink publication belong to design/foundation.css, never caller offsets.`)
    if (name !== "apps/desktop/src/design/foundation.css" && name !== fieldControlOwner && /--field-pad-inline\s*:/.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  Field padding belongs to foundation.css and the closed sentence role in layout/field-controls.css.`)
    if (name !== "apps/desktop/src/design/foundation.css" && /--field-(?:default|small|inline)-pad-inline\s*:/.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  Canonical ordinary, small and inline field metrics belong to foundation.css; shared parents only consume them.`)
    if (name !== "apps/desktop/src/design/foundation.css" && selectorSubjects(rule.selector).some((subject) => /\.arden-field(?:-shell)?(?![\w-])/.test(subject.replace(/:(?:has|not)\([^)]*\)/g, ""))) && /--hang-(?:start|end)\s*:/.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  Field hangs derive from actual padding, border and leading glyph in design/foundation.css; parents place that published interior.`)
    if (/\.(?:space-look__(?:section|label)|settings-surface-block|settings-space-(?:band|top))(?![\w-])/.test(rule.selector))
      forbidden.push(`${where(rule.index)}  Retired picker headings and mixed Card blocks belong to Section compact-picker and CardBlock.`)
    if (!name.includes("components/layout/") && selectorSubjects(rule.selector).some((subject) => contentStructure.test(subject.replace(/:(?:has|not)\([^)]*\)/g, ""))) && surfaceGeometry.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  Section, Card, CardBlock, Stack and Links own their placement in components/layout; style their payload instead.`)
    if (/\.(?:reading-peek__(?:scroll|bar|foot)|dialog__(?:body|footer)|settings-page-body|mw-ctx-content|automation-detail__footer(?:-spacer)?|change-sheet)(?![\w-])/.test(rule.selector))
      forbidden.push(`${where(rule.index)}  Retired surface geometry belongs to SurfacePage, SurfaceBody, SurfaceNav or SurfaceFoot.`)
    if (!name.includes("components/layout/") && selectorSubjects(rule.selector).some((subject) => surfaceStructure.test(subject.replace(/:(?:has|not)\([^)]*\)/g, ""))) && surfaceGeometry.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  SurfacePage, SurfaceHead, SurfaceBody, SurfaceNav and SurfaceFoot own their geometry in components/layout; style descendant payloads instead.`)
    if (/\.ask-dock[^,{]*\.card-foot(?![\w-])/.test(rule.selector))
      forbidden.push(`${where(rule.index)}  Dock pager reservation belongs to data-card-actions parents, never CardFoot.`)
    if (/\.(?:au-vcards|au-options|au-tabs__panel|proposal-offer__mark)(?![\w-])/.test(rule.selector))
      forbidden.push(`${where(rule.index)}  Retired answer grid/panel or proposal-mark placement uses the closed schema grid and card parent roles.`)
    if (name !== "apps/desktop/src/components/layout/card-layout.css" && (
      /--(?:settled-content-inset|ask-footer-gap)\s*:/.test(rule.declarations) ||
      (selectorSubjects(rule.selector).some((subject) => /(?:\.settled-card(?:__(?:section|part|actions))?(?![\w-])|\[data-(?:ask|settled)-part)/.test(subject)) && /(?:^|[;\s])(?:padding(?:-[\w-]+)?|gap|row-gap|column-gap)\s*:/.test(rule.declarations))
    ))
      forbidden.push(`${where(rule.index)}  Ask and settled-card part spacing and content tracks have one owner, components/layout/card-layout.css.`)
    if (selectorSubjects(rule.selector).some((subject) => /\.(?:ask-block__(?:detail|answer|timer|choices)|choice-pills|ask-fold__(?:task|note|bubble)|proposal-fold__note)(?![\w-])/.test(subject)) && [...rule.declarations.matchAll(/(?<![-\w])margin(?:-top|-bottom|-block(?:-start|-end)?)?\s*:\s*([^;]+)/g)].some(([, value]) => !["0", "0px"].includes(value.trim())))
      forbidden.push(`${where(rule.index)}  Card payloads keep no outer block margins; AskPart and SettledCardPart parents own conditional rhythm.`)
    if (/\.proposal-offer__inst-scroll(?![\w-])/.test(rule.selector))
      forbidden.push(`${where(rule.index)}  The proposal parent owns its bounded payload through one EdgeScroll.`)
    if (/\.(?:memory-modes|memory-place__find)(?![\w-])/.test(rule.selector))
      forbidden.push(`${where(rule.index)}  Memory's parent slot places its content; Find uses Button's shared size.`)
    if (name !== "apps/desktop/src/components/layout/card-layout.css" && !isRowHairline(name, rule) && (
      /--(?:approval-content-inset|automation-body-inset|automation-field-interior|card-content-inset)\s*:/.test(rule.declarations) ||
      (selectorSubjects(rule.selector).some((subject) => /\.(?:card-content__body|approval-card__heading|approval-heading(?:__meta)?|approval-sections|approval-instructions-field|approval-secret-field)(?![\w-])/.test(subject)) && surfaceGeometry.test(rule.declarations))
    ))
      forbidden.push(`${where(rule.index)}  CardContent and approval/document parents own payload, track and section geometry in layout/card-layout.css.`)
    if (/\.(?:approval-part|approval-frame__body|approval-card--bounded|approval-card__head|approval-document__(?:head|section|sections)|approval-edit__name-field)(?![\w-])/.test(rule.selector))
      forbidden.push(`${where(rule.index)}  Retired approval placement uses CardContent, ApprovalSections and the shared card parent; no feature head/part/document recipe.`)
    if (name !== "apps/desktop/src/components/layout/card-layout.css" && /\.ask-dock[^,{]*\.(?:approval-decision__details|ask-block__body|proposal-offer__body)(?![\w-])/.test(rule.selector))
      forbidden.push(`${where(rule.index)}  The dock publishes room and nested-cap mode; CardContent owns bounded payload behavior.`)
    if (/\.(?:approval-card__inset|approval-edit__head|approval-document__actions)(?![\w-])/.test(rule.selector))
      forbidden.push(`${where(rule.index)}  ApprovalCardParts owns approval head, field and action placement.`)
    if (/\.app-menu\s+\.(?:menu-row|arden-context-menu__lead|app-menu__plan)(?![\w-])/.test(rule.selector))
      forbidden.push(`${where(rule.index)}  AppMenu row anatomy belongs to MenuItemScope's rail appearance.`)
    if (/\.(?:task-peek__live(?:-glyph|-label)?|task-peek__chevron)(?![\w-])/.test(rule.selector))
      forbidden.push(`${where(rule.index)}  Task live operation rows use ListRow; the parent owns placement.`)
    if (/\.peek-body(?![\w-])/.test(rule.selector))
      forbidden.push(`${where(rule.index)}  PeekBody is retired: use SurfaceBody kind=peek.`)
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
    if (
      name.endsWith("design/base.css") &&
      /(?:^|[;\s])--(?:slider|automation|command-palette|instrument|tab-overflow|memory|chrome)-[\w-]*\s*:/.test(
        rule.declarations
      )
    )
      forbidden.push(
        `${where(rule.index)}  a component parameter is declared in base.css: put it on the component's root class (or in design/shell-chrome.css when several features read it).`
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
    for (const declaration of rule.declarations.matchAll(
      /(?<![-\w])(scrollbar-(?:width|color|gutter))\s*:\s*([^;]+)/g
    ))
      if (!(declaration[1] === "scrollbar-width" && declaration[2].trim() === "none"))
        forbidden.push(
          `${where(rule.index)}  "${declaration[0].trim()}" shows or reserves a scrollbar: no scroller takes a gutter (design/app.css hides every scrollbar; the scroll edge shows there is more).`
        )
    if (/\.btn(?![-\w])/.test(rule.selector))
      forbidden.push(`${where(rule.index)}  .btn is gone: style the button as .arden-button.`)
    if (/\.(?:dp-tabs?|dp-tab-indicator|segmented-control|tab-indicator)(?![-\w])/.test(rule.selector))
      forbidden.push(
        `${where(rule.index)}  a second tab recipe: use .arden-tabs, .arden-tab, .arden-segmented and .arden-tab-indicator.`
      )
    for (const found of rule.selector.matchAll(/\.([\w-]*-(?:pill|chip|badge|stamp)s?)(?![\w-])/g))
      if (!KNOWN_PILL_CLASSES.has(found[1]))
        forbidden.push(
          `${where(rule.index)}  .${found[1]} is a new pill: use <Badge> for a label or <Chip> for a toggle.`
        )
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
    if (
      /focus/.test(rule.selector) &&
      rule.selector !== ":where(:focus-visible)" &&
      /(?<![-\w])outline(?:-(?:width|style|color))?\s*:\s*(?!none\b|0\b)\S/.test(rule.declarations)
    )
      forbidden.push(
        `${where(rule.index)}  a focus rule draws its own outline: use box-shadow: var(--focus-ring) or var(--focus-ring-inset) (fields: border var(--field-ring-focus) + var(--field-halo); inline-editable text: no ring, var(--inline-edit-fill)).`
      )
  }
}

const COMPOSER_LAYOUT_OWNER = "apps/desktop/src/components/layout/composer-layout.css"
const COMPOSER_CONTROL_OWNER = "apps/desktop/src/components/layout/composer-controls.css"
const COMPOSER_PICKER_OWNER = "apps/desktop/src/components/layout/composer-picker.css"
const RECIPE_MESSAGE_OWNER = "apps/desktop/src/components/layout/recipe-message.css"
const RICH_FIELD_LAYOUT_OWNER = "apps/desktop/src/components/layout/rich-text-field.css"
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
    if (name !== RECIPE_MESSAGE_OWNER && subjects.some((subject) => /\.recipe-editor__(?:message|label-row|field|preview(?:-body)?|tools)(?![\w-])/.test(subject)) && /(?<![-\w])(?:padding|margin|gap|row-gap|column-gap|min-height|max-height)(?:-[a-z]+)*\s*:/.test(rule.declarations))
      forbidden.push(`${name}  RecipeMessage owns one field-aware edit/preview content track and tool-row placement.`)
    if (name !== RICH_FIELD_LAYOUT_OWNER && name !== RECIPE_MESSAGE_OWNER && subjects.some((subject) => /\.rich-text-field(?:-frame|__body)(?![\w-])/.test(subject)) && /(?<![-\w])(?:padding|margin|min-height|max-height)(?:-[a-z]+)*\s*:/.test(rule.declarations))
      forbidden.push(`${name}  The shared rich-field layout separates its painted frame and editable scroller; parent caps use its published variables.`)
    if (name !== "apps/desktop/src/design/foundation.css" && subjects.some((subject) => /\.rich-text-field-frame(?![\w-])/.test(subject)) && /(?:border-color|box-shadow)\s*:/.test(rule.declarations))
      forbidden.push(`${name}  Boxed editor focus and invalid paint share the canonical arden-field owner in foundation.css.`)
    if (name === "apps/desktop/src/components/layout/field-controls.css" && /\.arden-field.*(?:focus|aria-invalid)/.test(rule.selector) && /(?:border-color|box-shadow)\s*:/.test(rule.declarations))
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
      const legendReset = name.endsWith("features/chat/lib/visualization.css") && rule.selector === ".chart-legend__series"
      if (!legendReset)
        forbidden.push(`${name}  Shared chart geometry belongs to layout/chart-layout.css, injected into the sandbox beside the serialized chart/Stack recipe.`)
    }
    if (name !== CHART_LAYOUT_OWNER && /\.chart-tip__rows(?![\w-])/.test(rule.selector) && /--row-pad-inline\s*:/.test(rule.declarations))
      forbidden.push(`${name}  Chart total hairline inset belongs to the same chart layout owner in both documents.`)
    if (name.endsWith("features/chat/lib/visualization.css") && rule.selector === ".tooltip" && /(?<![-\w])(?:padding(?:-[\w-]+)?|border-radius)\s*:/.test(rule.declarations))
      forbidden.push(`${name}  Ordinary sandbox tooltip padding and radius exclude chart tips; their shell consumes the canonical popover inset and corner owners.`)
    if (name !== CONTENT_LAYOUT_OWNER && /--code-well-pad\s*:/.test(rule.declarations))
      forbidden.push(`${name}  CodeWell's padded and bare interiors have one owner in layout/content-layout.css.`)
    if (name !== CONTENT_LAYOUT_OWNER && /\.task-peek__file-content\s*>\s*\.arden-code-well(?![\w-])/.test(rule.selector))
      forbidden.push(`${name}  Task evidence selects CodeWell presentation reading; its host never retunes the well.`)
    if (name !== CONTENT_LAYOUT_OWNER && (rule.selector === ".task-peek__steps" || /\.task-peek__steps\s*\+/.test(rule.selector)) && /(?<![-\w])margin(?:-[\w-]+)?\s*:/.test(rule.declarations))
      forbidden.push(`${name}  The Task description parent places prose and steps, including optional first and last blocks.`)
    if (name !== CONTENT_LAYOUT_OWNER && subjects.some((subject) => /\.(?:arden-code-well(?:__body|--(?:padded|capped))?|code-block(?:-copy)?)(?![\w-])/.test(subject)) && CONTENT_GEOMETRY.test(rule.declarations))
      forbidden.push(`${name}  Shared code frame/pre/cap/action geometry belongs to layout/content-layout.css; syntax, type and paint stay local.`)
    if (name !== DIFF_LAYOUT_OWNER && /\.diff-layout__[\w-]+/.test(rule.selector) && CONTENT_GEOMETRY.test(rule.declarations))
      forbidden.push(`${name}  DiffLayout owns fixed review controls, pane rhythm and raw code tracks in layout/diff-layout.css.`)
  }
}

const PAGE_EMPTY = new Set(["work-table__empty", "automation-workspace__empty"])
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

// No CSS scroll-driven animation: on Electron 43 (Chromium 150) one on a
// scroller that appears or resizes, with text selected, crashed the renderer
// (a lifecycle update commits the selection, FrameSelection::SelectionHasFocus
// forces a style update, and the StateAllowsTreeMutations CHECK kills the
// page). A scroll-linked value is written by the scroll handler, as
// components/ui/scrollFade.ts does for the fade.
for (const path of [...css, ...ts]) {
  const body = text(path)
  for (const match of body.matchAll(
    /(?<![-\w])(?:(?:animation|scroll|view)-timeline(?:-[a-z]+)?|timeline-scope|(?:animation|scroll|view)Timeline(?:Name|Axis|Inset)?|timelineScope)(?![-\w])|\bnew (?:Scroll|View)Timeline\b/g
  ))
    forbidden.push(
      `${relative(root, path)}:${lineOf(body, match.index)}  a scroll-driven animation (${match[0]}) crashes the Electron 43 renderer with text selected: write the value from the scroll handler (components/ui/scrollFade.ts).`
    )
}

const KNOWN_ROW_CLASSES = new Set(["au-bars__row", "au-gallery__item", "au-option", "au-row", "automation-trigger-editor__row", "board-live-row", "board-queue-stack__item", "browser-preview__tray-row", "find-bar__row", "space-look__row", "task-list-item"])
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

const FACT_SPAN_OWNER = "apps/desktop/src/components/layout/fact-span.css"
const FACT_LIST_OWNER = "apps/desktop/src/components/layout/fact-list.css"
const APPROVAL_FACTS_OWNER = "apps/desktop/src/components/layout/approval-facts.css"
const isFactValueControl = (name, rule) =>
  name === FACT_LIST_OWNER && rule.selector.trim() === ".fact-value > .arden-button"
const isFactFieldControl = (name, rule) =>
  name === FACT_LIST_OWNER && rule.selector.trim() === ".fact-field > .arden-field"
const isMailFactsPlacement = (name, rule) =>
  name === APPROVAL_FACTS_OWNER && rule.selector.trim() === ".approval-mail > .fact-list"
const isFactAction = (name, rule) =>
  name === FACT_SPAN_OWNER && rule.selector.trim() === ".layout-fact-span > .arden-button"

const HANG_OWNERS = /^apps\/desktop\/src\/(?:design\/list-performance\.css|components\/layout\/row-list\.css)/
const NEGATIVE_INLINE =
  /(?<![-\w])margin(?:-inline(?:-start|-end)?|-left|-right)?\s*:[^;{}]*(?:calc\(\s*-[^;{}]*|(?<![\w(])-(?:\d|\.\d))[^;{}]*;/g
const inlineOfShorthand = (declaration) => {
  const value = declaration.replace(/^margin\s*:\s*/, "").replace(/;$/, "").trim()
  const parts = []
  let depth = 0
  let current = ""
  for (const ch of value) {
    if (ch === "(") depth++
    if (ch === ")") depth--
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

const ROW_SCALE_OWNER = "apps/desktop/src/components/layout/row-list.css"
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
    if (!ROW_SCALE_NAME[kind].test(value.trim()) && !(name === PANEL_ROWS_OWNER && panelLeadIsNamed && kind === "lead-size" && value.trim() === "var(--panel-lead-size)") && !(name === MENU_TRACK_OWNER && kind === "gap" && value.trim() === "var(--menu-row-gap)") && !(name === "apps/desktop/src/components/layout/composer-picker.css" && ((kind === "gap" && value.trim() === "var(--composer-picker-row-gap)") || (kind === "lead-size" && value.trim() === "var(--composer-picker-row-lead)"))))
      forbidden.push(
        `${name}  --row-${kind}: ${value.trim()}: a row's ${kind.replace("-", " ")} is one of the names in components/layout/row-list.css (the row scale), never a number.`
      )
}

reportLayoutBudgets({ root, css, ts, text, forbidden })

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
    if (isMailFactsPlacement(name, rule) && rule.declarations.trim() !== "padding-block: var(--space-1) var(--space-0-5);")
      forbidden.push(`${name}  mail's parent places recipients between siblings; fact tracks and control interiors belong to their owners.`)
    if (name !== FACT_LIST_OWNER && !isMailFactsPlacement(name, rule) && selectorsOf(rule.selector).some((selector) =>
      /\.(?:fact-list|fact|fact__(?:lead|key)|fact-(?:field|value))(?![\w-])/.test(selector) &&
      /(?:\.(?:fact-list|fact|fact__(?:lead|key)|fact-(?:field|value))(?![\w-])|\b(?:dt|dd)\b)/.test(subjectOf(selector))
    ) && /(?<![-\w])(?:display|grid(?:-[a-z]+)*|flex(?:-[a-z]+)*|padding(?:-[a-z]+)*|margin(?:-[a-z]+)*|gap|row-gap|column-gap|(?:min-|max-)?(?:width|height)|--fact-[\w-]+)\s*:/.test(rule.declarations))
      forbidden.push(`${name}  fact columns, rows, depth and value lanes belong to components/layout/fact-list.css; parents place the list as a whole.`)
    if (name === FACT_LIST_OWNER && /\.fact\.list-row(?![\w-])/.test(rule.selector) && /grid-template-columns\s*:/.test(rule.declarations) && !/grid-template-columns\s*:\s*subgrid\s*;/.test(rule.declarations))
      forbidden.push(`${name}  document facts consume their parent's subgrid; never repeat a fixed or guessed label track per row.`)
    if (name === FACT_LIST_OWNER && rule.selector.trim() === ".fact-list[data-layout=\"document\"]" && /display\s*:\s*flex\s*;/.test(rule.declarations))
      forbidden.push(`${name}  document FactList retains the common content-aware parent grid; rows and add/editor spans inherit its real tracks.`)
    if (/\.wiki-rename-sheet__body(?![\w-])/.test(rule.selector))
      forbidden.push(`${name}  rename request/review sibling spacing uses the shared Stack lg contract; do not restore a sheet-specific recipe.`)
    if (/\.(?:approval-mail__recipients|approval-edit__(?:facts|value))(?![\w-])/.test(rule.selector))
      forbidden.push(`${name}  retired fact placement/control recipe; use ApprovalFacts, the mail parent and FactValue with shared Button metrics.`)
    if (/\.(?:mw-prose|doc-prop-(?:editable|edit-input|value|content))(?![\w-])/.test(rule.selector))
      forbidden.push(`${name}  retired document recipe; ReadingDocument, document FactList, canonical Input and shared typeset own these roles.`)
    if (name !== "apps/desktop/src/design/foundation.css" && /\.arden-field-host(?![\w-])/.test(rule.selector) && /(?:border(?:-[\w-]+)?|box-shadow|background(?:-[\w-]+)?)\s*:/.test(rule.declarations) && name !== "apps/desktop/src/components/layout/row-list.css")
      forbidden.push(`${name}  structural field paint belongs to the same foundation owner as Input.`)
    if (/\.doc-props(?![\w-])/.test(rule.selector) && /(?<![-\w])(?:margin|padding)(?:-[a-z]+)*\s*:/.test(rule.declarations))
      forbidden.push(`${name}  ReadingDocument owns the metadata/body relationship; Properties has no external margin or padding correction.`)
    if (/\.(?:fact-list__span|doc-prop-add)(?![\w-])/.test(rule.selector))
      forbidden.push(`${name}  retired facts span/action recipe; use FactSpan and Button.`)
    if (name !== FACT_SPAN_OWNER && /\.layout-fact-span(?:--[\w-]+)?(?![\w-])/.test(rule.selector))
      forbidden.push(`${name}  facts span layout belongs to components/layout/fact-span.css; use FactSpan.`)
  }
}

const QUOTE_OWNER = "apps/desktop/src/components/layout/quote.css"
const MESSAGE_BOX_OWNER = "apps/desktop/src/components/layout/message-box.css"
const QUOTE_GEOMETRY = /(?<![-\w])(?:display|font(?:-[a-z]+)*|line-height|flex(?:-[a-z]+)*|contain|(?:min-|max-)?(?:inline-size|block-size|width|height)|padding(?:-[a-z]+)*|margin(?:-[a-z]+)*|gap|row-gap|column-gap)\s*:/
for (const path of css) {
  const name = relative(root, path)
  for (const rule of rulesOf(text(path))) {
    if (
      name !== MESSAGE_BOX_OWNER &&
      selectorsOf(rule.selector).some(
        (selector) => /\.layout-message-box(?![\w-])/.test(selector) || selector.trim() === ".board-message"
      ) &&
      QUOTE_GEOMETRY.test(rule.declarations)
    )
      forbidden.push(`${name}  message measure belongs to components/layout/message-box.css; use MessageBox.`)
    if (
      name !== QUOTE_OWNER &&
      selectorSubjects(rule.selector).some((subject) => /\.(?:layout-quote|board-user__quote)(?:__[\w-]+)?(?![\w-])/.test(subject)) &&
      QUOTE_GEOMETRY.test(rule.declarations)
    )
      forbidden.push(`${name}  quote layout belongs to components/layout/quote.css; use Quote and let its parent place it.`)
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
      forbidden.push(`${name}  Quote owns divider padding only; MessageContent/Bubble own its sibling spacing.`)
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
      const permitted = (name === SETTLED_WIDTH_OWNER && rule.selector === ".settled-card" && (
          (declaration[1] === "inline-size" && declaration[2].trim() === "fit-content") ||
          (declaration[1] === "max-inline-size" && declaration[2].trim() === "var(--bubble-measure)")
        )) ||
        (name === ANSWERED_WIDTH_OWNER && rule.selector === ".answered-question" && (
          (declaration[1] === "inline-size" && declaration[2].trim() === "fit-content") ||
          (declaration[1] === "max-inline-size" && declaration[2].trim() === "100%")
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
    if (name !== RAIL_LIST_OWNER && name !== "apps/desktop/src/components/layout/rail-notifications.css" && name !== "apps/desktop/src/components/layout/control-metrics.css" && /--rail-(?:depth|tree-|row-|fill-|lead-|label-|text-|end-)[\w-]*\s*:|\.(?:rail-place-head|rail-content|rail-tree|rail-note|rail-actions|rail-track-row)(?![\w-])/.test(`${rule.selector} { ${rule.declarations}`))
      forbidden.push(`${name}  Rail tracks, semantic depth and place/tree anatomy belong to components/layout/rail-list.css.`)
    if (name !== RAIL_LIST_OWNER && !isRowHairline(name, rule) && /\.(?:workspace-rail__(?:nav-row|session|session-mark|footer|app-trigger|scroll)|spaces-pinned|memory-(?:row|note))(?![\w-])/.test(rule.selector) && /(?:^|[;\s])(?:padding(?:-[a-z-]+)?|margin(?:-[a-z-]+)?|gap|row-gap|column-gap|grid-template-columns|height|min-height|width|place-items)\s*:/.test(rule.declarations))
      forbidden.push(`${name}  Rail and tree placement has one parent owner in components/layout/rail-list.css; keep only paint/state in hosts.`)
    if (name !== RAIL_LIST_OWNER && /\.rail-list(?![\w-])/.test(rule.selector))
      forbidden.push(`${name}  RailList geometry belongs to components/layout/rail-list.css.`)
    if (name !== RAIL_SECTION_OWNER && name !== RAIL_LIST_OWNER && /\.layout-section\[data-variant=["']rail["']\]/.test(rule.selector))
      forbidden.push(`${name}  Rail section geometry belongs to components/layout/layout.css.`)
  }
}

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

for (const message of forbidden) console.error(message)
if (forbidden.length > 0) process.exitCode = 1

const REVEAL_EXEMPT = [
  ["features/chat/components/inline-figures.css", "a chart's value labels belong to its marks"],
  ["features/chat/lib/visualization.css", "a chart's value labels belong to its marks"],
  [".arden-resize-handle", "an edge line drawn by a pseudo-element, which cannot carry an attribute"],
  [".computer-replay__strip", "the current frame goes from 40% to full: emphasis, not a reveal"]
]
for (const path of css) {
  const name = relative(src, path)
  const body = text(path)
  for (const match of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = match[1].trim()
    if (!/opacity:\s*1\b/.test(match[2])) continue
    if (!/:hover|:focus-within|:focus-visible/.test(selector)) continue
    if (REVEAL_EXEMPT.some(([where]) => name === where || selector.includes(where))) continue
    console.error(
      `apps/desktop/src/${name}:${lineOf(body, match.index)}  a hover reveal is written by hand: mark the control data-reveal inside a data-reveal-scope (design/foundation.css).`
    )
    process.exitCode = 1
  }
}

for (const path of css) {
  const name = relative(src, path)
  const body = text(path)
  for (const match of body.matchAll(
    /calc\(var\(--(?:chat|report)-(?:turn|block|group|row)-gap\)\s*-\s*var\(--space-2\)\)/g
  )) {
    console.error(
      `apps/desktop/src/${name}:${lineOf(body, match.index)}  a row is padded by a gap minus the 8px seam: give the row a gapBefore in the virtualizer instead.`
    )
    process.exitCode = 1
  }
}

for (const name of ["features/chat/chat.css", "components/ui/ask.css", "components/layout/transcript.css", "components/layout/message-content.css"]) {
  const body = text(join(src, name))
  for (const match of body.matchAll(/([^{}]+)\{/g)) {
    const selector = match[1]
    if (
      !selector.includes("[data-chat-role") ||
      !/(?:\+|:has\()/.test(selector) ||
      selector.includes(".chat-row")
    ) continue
    console.error(
      `apps/desktop/src/${name}:${lineOf(body, match.index)}  role-only chat adjacency: use the shared boundary projection.`
    )
    process.exitCode = 1
  }
}

const SCRIM_ALLOWED = ["design/app.css", "features/onboarding/onboarding.css"]
for (const path of css) {
  const name = relative(src, path)
  if (SCRIM_ALLOWED.includes(name)) continue
  const body = text(path)
  for (const match of body.matchAll(/\.[\w-]*(?:scrim|backdrop)[\w-]*/g)) {
    console.error(
      `apps/desktop/src/${name}:${lineOf(body, match.index)}  ${match[0]}: a second backdrop. Open a Dialog (components/ui/Dialog.tsx); the shared ModalScrim is the window's one dim.`
    )
    process.exitCode = 1
  }
}

const PLACEHOLDER_OWN = [
  [".inline-edit", "the in-place edit reads as the text it replaces"],
  ["[data-proposed]", "a proposed title is a draft, not an empty field"],
  ["visualization.css", "model-authored visualization HTML, not app fields"]
]
for (const path of css) {
  const name = relative(src, path)
  const body = text(path)
  for (const match of body.matchAll(/([^{}]*(?:::placeholder|\[data-placeholder\])[^{}]*)\{([^{}]*)\}/g)) {
    if (PLACEHOLDER_OWN.some(([part]) => name.endsWith(part) || match[1].includes(part))) continue
    const color = /(?:^|[;\s])color:\s*([^;]+)/.exec(match[2])
    if (color === null || color[1].trim() === "var(--placeholder)") continue
    console.error(
      `apps/desktop/src/${name}:${lineOf(body, match.index)}  ${match[1].trim().slice(0, 60)}: a placeholder colour of its own. Use var(--placeholder) (design/base.css).`
    )
    process.exitCode = 1
  }
}
