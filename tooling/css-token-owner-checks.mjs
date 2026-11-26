import { readFileSync, readdirSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { rulesOf, selectorsOf, subjectOf } from "./css-audit.mjs"
import { popoverContainmentProblems, popoverRecipeProblems, rowReachProblems } from "./css-reach.mjs"
import { SELECTOR, DECLARATION, CSS_FILE } from "./css-token-values.mjs"
import { isRowHairline, MENU_TRACK_OWNER } from "./css-token-owners.mjs"


export const checkOwners = ({ root, src, css, ts, text, lineOf, forbidden, selectorSubjects }) => {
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

const contentStructure = /\.(?:layout-(?:section(?:__[\w-]+)?|card(?:-block)?|stack|links))(?![\w-])/
const surfaceStructure = /\.(?:surface-page|surface-head(?:__[\w-]+)?|layout-body|surface-nav|layout-foot)(?![\w-])/
const surfaceGeometry = /(?:^|[;\s])(?:padding(?:-[\w-]+)?|margin(?:-[\w-]+)?|gap|row-gap|column-gap|(?:min-|max-)?(?:width|height)|display|grid(?:-[\w-]+)?|border-radius|--(?:page-[\w-]+|head-[\w-]+|line-(?:end-min|inset-end|pad-[\w-]+)|surface-inset|text-inset|content-gutter|diff-inset))\s*:/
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
    const whenFieldReset = name === CSS_FILE.chat && rule.selector === SELECTOR.approvalEditWhenTrigger && rule.declarations.match(/--menu-row-(?:inset|gap)\s*:[^;]+;/g)?.join("") === DECLARATION.menuRowInsetZero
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
    if (name !== CSS_FILE.transcript && /\.board-error-message__(?:actions|detail-slot)(?![\w-])/.test(rule.selector) && /(?<![-\w])(?:padding|margin|gap|row-gap|column-gap)(?:-[\w-]+)?\s*:/.test(rule.declarations))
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
    if (name !== checkboxRowOwner && name !== CSS_FILE.rowHairlines && /\.(?:checkbox-row(?:__[\w-]+)?|checkbox-rows(?:__[\w-]+)?)(?![\w-])/.test(rule.selector) && surfaceGeometry.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  CheckboxRows owns first-line, detail, end and preview geometry; callers retain payload paint.`)
    if (name !== CSS_FILE.foundation && /\.arden-checkbox(?![\w-])/.test(rule.selector) && /(?:padding|margin|inset)(?:-[\w-]+)?\s*:/.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  A checkbox beside text uses CheckboxRow first-line alignment, never a child offset.`)
    if (name !== CSS_FILE.multiChoice && /\.multi-choice(?:__[\w-]+)?(?![\w-])/.test(rule.selector) && surfaceGeometry.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  MultiChoiceGroup owns independent toggle placement and intrinsic compact option geometry.`)
    if (name !== CSS_FILE.layout && /\.editable-title(?![\w-])/.test(rule.selector) && surfaceGeometry.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  EditableTitle and SurfaceHead share the title fill/text track in layout.css.`)
    if (/--swatch-gap\s*:/.test(rule.declarations) || (name !== CSS_FILE.swatches && /--swatch-(?:size|shadow)\s*:/.test(rule.declarations)))
      forbidden.push(`${where(rule.index)}  Swatches owns closed size and outlined paint; callers cannot retune its gap, size or shadow.`)
    if (name !== CSS_FILE.controlMetrics && /--inline-edit-title-inset\s*:/.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  Editable page-title inset has one intrinsic metric in control-metrics.css.`)
    if (/\.(?:ask-block__quiet|automation-trigger-editor__(?:only-if-add|condition-add)|browser-pane__takeover|hand-note__(?:primary|inline)|inbox-row__dismiss--word)(?![\w-])/.test(rule.selector))
      forbidden.push(`${where(rule.index)}  Retired ordinary-action recipes use Button's closed roles; their parents own placement.`)
    if (name !== CSS_FILE.controlMetrics && /--control-lane-(?:inline|row)-(?:width|height|glyph)\s*:/.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  Compact icon-lane geometry has one owner, control-metrics.css.`)
    const rowRoleGeometry = /(?:^|[;\s])(?:display|grid(?:-[\w-]+)?|flex(?:-[\w-]+)?|align(?:-[\w-]+)?|justify(?:-[\w-]+)?|padding(?:-[\w-]+)?|margin(?:-[\w-]+)?|gap|row-gap|column-gap|(?:min-|max-)?(?:width|height))\s*:/
    const rowRoleOwners = [
      ["apps/desktop/src/components/layout/reference-list.css", /\.(?:reference-(?:list|row|group)(?:__[\w-]+)?|history-(?:rows|row)(?:__[\w-]+)?)(?![\w-])/],
      ["apps/desktop/src/components/layout/setup-rows.css", /\.automation-setup(?:[\w-]*|__[\w-]+)(?![\w-])/],
      ["apps/desktop/src/components/layout/work-list.css", /\.(?:work-list|work-table__(?:row|cell-main|main|cell-state))(?![\w-])/],
      ["apps/desktop/src/components/layout/task-state.css", /\.task-state(?![\w-])/]
    ]
    for (const [owner, role] of rowRoleOwners)
      if (name !== owner && rowRoleGeometry.test(rule.declarations) && selectorSubjects(rule.selector).some((subject) => role.test(subject)))
        forbidden.push(`${where(rule.index)}  Collection tracks and row geometry belong to ${owner}; keep host paint and payload typography separate.`)
    forbidden.push(...rowReachProblems(name, rule, where(rule.index), selectorSubjects(rule.selector)), ...popoverRecipeProblems(name, rule, where(rule.index), selectorSubjects(rule.selector)))
    if (/\.(?:mw-lk-(?:row|body|title|sub|summary)|mw-bl-(?:group|title)|mw-rec(?:s(?:-more)?)?|automation-setup-add__label)(?![\w-])/.test(rule.selector))
      forbidden.push(`${where(rule.index)}  Retired raw collection recipes use ReferenceList, HistoryRows or SetupRows.`)
    if (/\.(?:settings-(?:setting-row|sub-row|sub-hint|drow|thead|archive-actions|event-automations|recipe--off)|model-(?:pair|reindex(?:-bar)?)|task-peek__(?:agents-title|file(?:-row|-name)?))(?![\w-])/.test(rule.selector))
      forbidden.push(`${where(rule.index)}  Retired Settings/Panel row anatomy belongs to SettingsRows and PanelRows; use their closed slots.`)
    if (!name.includes("components/layout/") && /(?:\.(?:panel-list(?:__[\w-]+)?|panel-rows|setting-row(?:-(?:hint|actions)|__progress)|setting-data-head)(?![\w-])|\[data-settings-row)/.test(rule.selector) && surfaceGeometry.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  SettingsRows and PanelRows own their row, title, hint, action and scroll tracks in components/layout.`)
    if (/(?:--end-text-pad|--icon-button-bearing)\s*:|\.task-peek__copy(?![\w-])/.test(`${rule.selector} { ${rule.declarations}`))
      forbidden.push(`${where(rule.index)}  Retired end padding, glyph bearing and dated Copy recipes belong to control-metrics.css and Button textRole metadata.`)
    if (name !== CSS_FILE.controlMetrics && /--(?:control-glyph-bearing|row-glyph-bearing|control-bearing-(?:four|six)|button-pad-inline-(?:sm|metadata))\s*:/.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  Intrinsic text padding and the glyph-bearing mapping have one owner, components/layout/control-metrics.css; parents consume its metrics.`)
    if (name !== CSS_FILE.base && /--glyph-bearing\s*:/.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  The default glyph bearing belongs to design/base.css; control-metrics.css selects each mark's actual bearing.`)
    if (name !== CSS_FILE.foundation && /--(?:hang-bearing-(?:start|end)|field-(?:border-inset|text-inset-start))\s*:/.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  Field interiors and Button ink publication belong to design/foundation.css, never caller offsets.`)
    if (name !== CSS_FILE.foundation && name !== fieldControlOwner && /--field-pad-inline\s*:/.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  Field padding belongs to foundation.css and the closed sentence role in layout/field-controls.css.`)
    if (name !== CSS_FILE.foundation && /--field-(?:default|small|inline)-pad-inline\s*:/.test(rule.declarations))
      forbidden.push(`${where(rule.index)}  Canonical ordinary, small and inline field metrics belong to foundation.css; shared parents only consume them.`)
    if (name !== CSS_FILE.foundation && selectorSubjects(rule.selector).some((subject) => /\.arden-field(?:-shell)?(?![\w-])/.test(subject.replace(/:(?:has|not)\([^)]*\)/g, ""))) && /--hang-(?:start|end)\s*:/.test(rule.declarations))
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
    if (name !== CSS_FILE.cardLayout && (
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
    if (name !== CSS_FILE.cardLayout && !isRowHairline(name, rule) && (
      /--(?:approval-content-inset|automation-body-inset|automation-field-interior|card-content-inset)\s*:/.test(rule.declarations) ||
      (selectorSubjects(rule.selector).some((subject) => /\.(?:card-content__body|approval-card__heading|approval-heading(?:__meta)?|approval-sections|approval-instructions-field|approval-secret-field)(?![\w-])/.test(subject)) && surfaceGeometry.test(rule.declarations))
    ))
      forbidden.push(`${where(rule.index)}  CardContent and approval/document parents own payload, track and section geometry in layout/card-layout.css.`)
    if (/\.(?:approval-part|approval-frame__body|approval-card--bounded|approval-card__head|approval-document__(?:head|section|sections)|approval-edit__name-field)(?![\w-])/.test(rule.selector))
      forbidden.push(`${where(rule.index)}  Retired approval placement uses CardContent, ApprovalSections and the shared card parent; no feature head/part/document recipe.`)
    if (name !== CSS_FILE.cardLayout && /\.ask-dock[^,{]*\.(?:approval-decision__details|ask-block__body|proposal-offer__body)(?![\w-])/.test(rule.selector))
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
        (time) => Number(time[1]) !== 0 && time[0] !== DECLARATION.oneMillisecond
      )
      if (times.length > 0 || /cubic-bezier\(|linear\(/.test(declaration[1]))
        forbidden.push(
          `${where(rule.index)}  a raw length or curve in "${declaration[0].trim()}": read var(--motion-*) and var(--smooth-out) / --ease-snap / --ease-move (lib/motion/tokens.ts).`
        )
    }
    for (const declaration of rule.declarations.matchAll(
      /(?<![-\w])(scrollbar-(?:width|color|gutter))\s*:\s*([^;]+)/g
    ))
      if (!(declaration[1] === DECLARATION.scrollbarWidth && declaration[2].trim() === DECLARATION.none))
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
      rule.selector !== SELECTOR.whereFocusVisible &&
      /(?<![-\w])outline(?:-(?:width|style|color))?\s*:\s*(?!none\b|0\b)\S/.test(rule.declarations)
    )
      forbidden.push(
        `${where(rule.index)}  a focus rule draws its own outline: use box-shadow: var(--focus-ring) or var(--focus-ring-inset) (fields: border var(--field-ring-focus) + var(--field-halo); inline-editable text: no ring, var(--inline-edit-fill)).`
      )
  }
}

}
