const SOURCE = ["src/**/*.{ts,tsx}"];
const TESTS = ["src/**/*.test.{ts,tsx}"];

/** @type {import("../lint.contracts.mjs").SourceContract[]} */
export default [
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/ui/rowMenu.ts"],
    forbid: "Literal[value='F10']",
    message:
      "components/ui/rowMenu owns the keyboard context-menu recipe: spread rowMenuTriggers, or use isMenuKey and menuAtRow."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/ui/FieldGroup.tsx"],
    forbid: "Literal[value=/(^|\\s)arden-field-(group|help)(\\s|$)/]",
    message:
      "FieldGroup alone owns the native text field's label/help/error scaffold and message IDs."
  },
  {
    files: ["src/components/ui/Input.tsx", "src/components/ui/Textarea.tsx"],
    require: "JSXIdentifier[name='FieldGroup']",
    message:
      "Input and Textarea compose the shared FieldGroup; retain their distinct native interiors."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid:
      "JSXOpeningElement[name.name='FieldGroup'] > :matches(JSXAttribute[name.name=/^(className|style)$/], JSXSpreadAttribute)",
    message: "FieldGroup owns label/help/error rhythm without caller geometry."
  },
  {
    files: ["src/features/chat/lib/srcdoc.ts"],
    require: "ImportDeclaration[source.value='@/components/ui/scrollFadeRuntime']",
    message: "The sandbox serializes the same DOM scroll-fade owner as React; never copy a watcher."
  },
  {
    files: ["src/features/chat/lib/srcdoc.ts"],
    require: "ImportDeclaration[source.value='@/design/scroll.css?raw']",
    message: "Sandbox tooltip bodies use the canonical house mask, not a second fade recipe."
  },
  {
    files: [
      "src/features/chat/lib/visualization-chart-cursor.js",
      "src/features/chat/lib/visualization-runtime.js"
    ],
    require: "CallExpression[callee.name='showTooltipContent']",
    message: "Both tooltip paths share one painted shell and faded inner-body composition."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid:
      "JSXOpeningElement[name.name=/^(FeedbackBody|NoteCard|NoteContent|HandNoteHost|ServiceColumn|RecoveryPanel|FirstRunPage|FirstRunColumn|TourPanel|TourText|ProblemReportLayout|EmptyMessage|NoticeSlot|ToastLayout)$/] > :matches(JSXAttribute[name.name=/^(className|style)$/], JSXSpreadAttribute)",
    message:
      "Feedback, note, onboarding, service, toast, empty and notice parents have closed roles; they own spacing and control interiors."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid:
      "JSXOpeningElement[name.name='InlineError'] JSXAttribute[name.name='className'] Literal[value=/(^|\\s)(p[xytrblse]?|m[xytrblse]?|gap|space-[xy])-([0-9]|\\[|auto)/]",
    message:
      "InlineError owns notice paint and announcement. Put spacing on its shared host parent or a closed NoticeSlot."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid:
      "Literal[value=/(^|\\s)(rule-pick-error|board-redirect__error|proposal-offer__note)(\\s|$)/]",
    message:
      "Rule, redirect and proposal failure notes use InlineError; their parents retain placement."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/layout/NoticeSlot.tsx"],
    forbid: "JSXAttribute[name.name='data-notice-slot']",
    message: "NoticeSlot owns the closed host placement roles."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/layout/FeedbackLayout.tsx"],
    forbid: "JSXAttribute[name.name='data-note-kind']",
    message: "NoteCard owns pinned and native note interiors."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/layout/EmptyMessage.tsx"],
    forbid: "JSXAttribute[name.name='data-empty-kind']",
    message: "EmptyMessage owns title/detail/action layout for its distinct page and dialog hosts."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/layout/ToastLayout.tsx"],
    forbid: "Literal[value=/^arden-toast(?:__(body|head|title|status|description|lane))?$/]",
    message: "ToastLayout is the one actual task/notice frame and copy/action anatomy."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid:
      "JSXOpeningElement[name.name=/^(DiffLayout|DiffColumns|DiffPane)$/] > :matches(JSXAttribute[name.name=/^(className|style)$/], JSXSpreadAttribute)",
    message:
      "DiffLayout owns fixed controls and the scroller; closed DiffColumns and DiffPane roles own comparison tracks without caller geometry."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/layout/DiffLayout.tsx"],
    forbid:
      "JSXAttribute[name.name='data-diff-review'], JSXAttribute[name.name='data-rendered-prose-diff']",
    message: "DiffLayout and DiffColumns are the only review and rendered comparison chassis."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/ui/CodeWell.tsx"],
    forbid: "JSXAttribute[name.name='data-code-presentation']",
    message:
      "CodeWell selects its own closed well or reading presentation; hosts do not draw another well recipe."
  },
  {
    files: ["src/components/ui/DiffReview.tsx", "src/components/ui/RenderedProseDiff.tsx"],
    forbid: "Literal[value=/(^|\\s)(px-4|py-4|py-2.5|mb-3|mb-4|pb-2)(\\s|$)/]",
    message:
      "DiffLayout owns framed/bare bars and conditional pane rhythm; renderers provide content and state."
  },
  {
    files: ["src/components/ui/charts/ChartTip.tsx"],
    forbid: "JSXAttribute[name.name='padding']",
    message:
      "React and sandbox chart shells consume the same default popover inset; the tip adds no second interior."
  },
  {
    files: ["src/components/ui/CodeBlock.tsx"],
    require: "CallExpression[callee.name='fadeEdges']",
    message: "The fenced-code owner's actual pre wears the shared house fade in every branch."
  },
  {
    files: ["src/components/ui/CodeBlock.tsx"],
    require: "JSXIdentifier[name='HoverActions']",
    message: "Fenced code uses the same fixed content-action owner as tables and visualizations."
  },
  {
    files: ["src/components/ui/RawDiffRenderer.tsx"],
    forbid: "Literal[value=/(^|\\s)overflow-(auto|scroll|hidden|clip)(\\s|$)/]",
    message:
      "Raw diff grows inside DiffLayout's single faded scroller; it neither scrolls again nor clips wide content."
  },
  {
    files: ["src/features/chat/lib/srcdoc.ts"],
    require: "ImportDeclaration[source.value='@/components/layout/chart-layout.css?raw']",
    message: "Sandbox and React charts consume the same shared chart geometry stylesheet."
  },
  {
    files: ["src/features/chat/lib/srcdoc.ts"],
    require: "ImportDeclaration[source.value='@/components/layout/corners.css?raw']",
    message:
      "Sandbox chart shells consume canonical corners with their snapshotted menu/shell/row/floor tokens."
  },
  {
    files: ["src/components/ui/charts/ChartTip.tsx"],
    require: "CallExpression[callee.name='chartTipShellAttributes']",
    message: "React chart tips and sandbox chart tips share the same shell identity recipe."
  },
  {
    files: [
      "src/features/chat/lib/visualization-chart-cursor.js",
      "src/features/chat/lib/visualization-runtime.js"
    ],
    require: "CallExpression[callee.name='chartTooltipShell']",
    message:
      "Both sandbox chart-tooltip paths use the canonical shared shell adapter, including generic-tooltip reuse."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/layout/ComposerLayout.tsx"],
    forbid: "JSXAttribute[name.name='data-composer-layout']",
    message:
      "ComposerLayout owns closed full, compact and capture tracks; do not publish another host recipe."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid:
      "JSXOpeningElement[name.name=/^(ComposerLayout|ComposerInputRow|ComposerPrelude|ComposerFoot|ComposerAttachments|ComposerStack|ComposerWrap|ComposerPickerLayout|ComposerPickerSection|ComposerPickerStatus|ComposerPickerFooter|ComposerPickerHint)$/] > :matches(JSXAttribute[name.name=/^(className|style)$/], JSXSpreadAttribute)",
    message:
      "Composer and picker parents have closed roles; their shared owner places children without a class/style escape."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/layout/ComposerLayout.tsx"],
    forbid:
      "Literal[value=/(^|\\s)(board-composer-stack|board-composer-wrap|board-composer__input-row|composer-layout|composer-prelude|composer-foot|composer-attachments|agent-chat-peek__(foot|attachments))(\\s|$)/], TemplateElement[value.raw=/(^|\\s)(board-composer-stack|board-composer-wrap|board-composer__input-row|composer-layout|composer-prelude|composer-foot|composer-attachments|agent-chat-peek__(foot|attachments))(\\s|$)/]",
    message: "ComposerLayout and its closed slots replace raw composer placement classes."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/layout/ComposerPickerLayout.tsx"],
    forbid:
      "Literal[value=/(^|\\s)(command-picker|composer-picker-(section|caption|status|footer|hint|key))(\\s|$)/], TemplateElement[value.raw=/(^|\\s)(command-picker|composer-picker-(section|caption|status|footer|hint|key))(\\s|$)/]",
    message:
      "ComposerPickerLayout owns the command picker's frame, section, word/status/footer and hint anatomy."
  },
  {
    files: [
      "src/features/chat/components/Composer.tsx",
      "src/components/ui/ComposerField.tsx",
      "src/app/QuickCapture.tsx"
    ],
    require: "JSXIdentifier[name='ComposerLayout']",
    message: "Every full, compact and quick-capture composer consumes the shared parent tracks."
  },
  {
    files: ["src/app/QuickCapture.tsx"],
    require: "JSXIdentifier[name='ComposerControls']",
    message:
      "Quick capture composes the same ComposerControls/Toolbar owner as full and compact composers."
  },
  {
    files: ["src/features/chat/components/Composer.tsx"],
    forbid: "CallExpression[callee.name='useScrollFade']",
    message:
      "RichTextField owns the editable scroller's fade once; the full composer must not attach it again."
  },
  {
    files: ["src/components/ui/RichTextField.tsx"],
    require: "CallExpression[callee.name='useScrollFade']",
    message:
      "The one editable DOM owner supplies the house fade for bare and boxed scrolling bodies."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/layout/MessageContent.tsx"],
    forbid: "JSXAttribute[name.name=/^data-(message-(content|bubble)|bubble-label)$/]",
    message:
      "MessageContent, Bubble and BubbleLabel own closed transcript roles and spacing; do not draw another recipe."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid:
      "JSXOpeningElement[name.name=/^(Bubble|BubbleLabel|MessageContent)$/] > :matches(JSXAttribute[name.name=/^(className|style|panel)$/], JSXSpreadAttribute)",
    message:
      "Transcript pieces expose closed roles; their shared parent owns spacing and compact profiles."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/ui/AskShell.tsx"],
    forbid: "JSXAttribute[name.name='data-ask-part']",
    message:
      "AskPart is the closed body role; AskShell and card-layout.css own its track and spacing."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/ui/SettledCard.tsx"],
    forbid: "JSXAttribute[name.name='data-settled-part']",
    message: "SettledCardPart is the closed history content role; do not draw a second part recipe."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid:
      "JSXOpeningElement[name.name=/^(AskPart|SettledCardPart|BlockStack)$/] > :matches(JSXAttribute[name.name=/^(className|style)$/], JSXSpreadAttribute)",
    message:
      "Card and schema part parents own closed geometry; use their role props rather than caller spacing."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid:
      "Literal[value=/(^|\\s)(au-vcards|au-options|au-tabs__panel|proposal-offer__mark)(\\s|$)/], TemplateElement[value.raw=/(^|\\s)(au-vcards|au-options|au-tabs__panel|proposal-offer__mark)(\\s|$)/]",
    message: "Retired answer grid/panel and proposal mark classes use the shared parent roles."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid:
      "JSXOpeningElement[name.name=/^(Tabs|Tab|TabItem|SpaceTabs|SpaceTabItem|TaskTabs|TaskTab|PreviewTabs|PreviewTab|MediumTabs|MediumTab|ServiceTabs|ServiceTab|FormatTabs|FormatTab|UnderTabs|UnderTab|SegmentedTabs|SegmentedTab|ModeTabsList|ModeTab|TabPanels|TabsGroup|TabIndicator|NestedViewLayers)$/] > :matches(JSXSpreadAttribute, JSXAttribute[name.name=/^(className|style|indicatorClassName)$/]), JSXOpeningElement[name.property.name=/^(Tabs|Tab)$/] > :matches(JSXSpreadAttribute, JSXAttribute[name.name=/^(className|style|indicatorClassName)$/])",
    message:
      "Tabs, grouped rail anatomy, content panels and selection fills have closed shared layout roles; no caller class, style, indicator or spread escape."
  },
  {
    files: [
      "src/components/ui/Tabs.tsx",
      "src/components/ui/TabIndicator.tsx",
      "src/components/ui/TabPanels.tsx",
      "src/components/ui/NestedViews.tsx",
      "src/components/ui/NestedViewLayers.tsx"
    ],
    forbid: "TSPropertySignature[key.name=/^(className|style|indicatorClassName)$/]",
    message:
      "Navigation shells expose closed semantic placement modes; do not reopen arbitrary geometry APIs."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid:
      "ImportSpecifier[imported.name='tabMotion'], Identifier[name=/^(bindTabs|syncTabIndicator|ensureTabIndicator)$/], Literal[value=/(^|\\s)(task-menu__view|space-peek__view|settings-nav-(row|highlight|group(-label)?)|browser-preview__task|settings-page-frame|automation-workspace__detail-swap|mw-ctx-link-content|chat-terminal__toolbar)(\\s|$)/]",
    message:
      "Retired navigation recipes use closed NestedViews/Tabs/TabPanels/Toolbar roles and the shared React selection indicator."
  },
  {
    files: ["src/lib/motion/boardMotion.ts"],
    forbid:
      "CallExpression[callee.object.name='document'][callee.property.name='createElement'][arguments.0.value='span']",
    message:
      "React TabIndicator is the only selection-fill renderer; boardMotion retains boot and CSS-length measurement only."
  },
  {
    files: ["src/features/memory/components/MemoryInstruments.tsx"],
    forbid:
      "JSXOpeningElement[name.name='button']:not(:has(JSXAttribute[name.name='data-selection-value']))",
    message: "Memory choices remain native optional toggles; independent actions compose Button."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/ui/MenuItem.tsx"],
    forbid:
      "Literal[value=/(^|\\s)arden-context-menu__label(\\s|$)/], TemplateElement[value.raw=/(^|\\s)arden-context-menu__label(\\s|$)/]",
    message:
      "MenuHeading is the one context line above menu rows; its parent owns the shared row inset."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid:
      "JSXOpeningElement[name.name='MenuHeading'] > :matches(JSXAttribute[name.name=/^(className|style)$/], JSXSpreadAttribute), ImportSpecifier[imported.name='MenuHeading'][local.name!='MenuHeading']",
    message:
      "MenuHeading consumes the menu parent's track; pass content without geometry overrides, aliases or spreads."
  },
  {
    files: ["src/components/domain/preview/usePreview.tsx"],
    forbid: "JSXOpeningElement[name.name='AnchoredPopover'] > JSXAttribute[name.name='padding']",
    message:
      "usePreview keeps AnchoredPopover's default inset and full-panel hover boundary; never disable the shell perimeter."
  },
  {
    files: [
      "src/components/ui/ConfirmAction.tsx",
      "src/components/ui/CopyButton.tsx",
      "src/components/domain/EventTriggerEditor.tsx",
      "src/app/HandNote.tsx",
      "src/features/browser/components/BrowserPane.tsx",
      "src/features/chat/components/ProposalFold.tsx"
    ],
    forbid: "JSXOpeningElement[name.name='button']",
    message:
      "Ordinary confirmation, copy, add, takeover and note actions compose Button; keep compact footprints and text interiors in its shared closed roles."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid:
      "Literal[value=/(^|\\s)(ask-block__quiet|automation-trigger-editor__(only-if-add|condition-add)|browser-pane__takeover|hand-note__(primary|inline)|inbox-row__dismiss--word)(\\s|$)/]",
    message:
      "Retired ordinary-action recipes use Button. Their parent owns sibling gaps, alignment and reveal placement."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/layout/**"],
    forbid:
      "JSXOpeningElement[name.name=/^(EditableTitle|CheckboxRows|CheckboxRow|CheckboxPreview|MultiChoiceGroup|MultiChoiceOption|Swatches)$/] > JSXAttribute[name.name=/^(className|style|[A-Za-z]*ClassName)$/]",
    message:
      "Field and choice parents own their tracks. Use closed roles and sizes without geometry overrides."
  },
  {
    files: [
      "src/features/work/components/TaskPeekSections.tsx",
      "src/features/feedback/ProblemReport.tsx"
    ],
    forbid:
      "JSXOpeningElement[name.name='Checkbox'] > JSXAttribute[name.name=/^(className|style)$/], JSXElement[openingElement.name.name='label'] JSXOpeningElement[name.name='Checkbox']",
    message:
      "CheckboxRow owns multiline checkbox alignment and accessible text placement; do not offset the checkbox or rebuild its label."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/layout/**"],
    forbid:
      "Literal[value=/(^|\\s)(automation-detail__title|automation-trigger-editor__(number|time|days|day)|space-look__colours|problem-sheet__(items|t|d|log)|checkbox-(rows|row)(__[a-z-]+)?|multi-choice(__[a-z-]+)?|editable-title)(\\s|$)/]",
    message:
      "Retired field and choice classes use Input/Select sentence appearances, EditableTitle, CheckboxRows, MultiChoiceGroup and Swatches."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/layout/**"],
    forbid:
      "Literal[value=/(^|\\s)(mw-lk-(row|body|title|sub|summary)|mw-bl-(group|title)|mw-recs?(-more)?|work-table__(row|cell-main|main|cell-state)|automation-setup(-row(--child|__label|__value)?|-group|-body(__in)?|-triggers|-trigger(__editor)?|-row-reset)?)(\\s|$)/]",
    message:
      "ReferenceList, HistoryRows, WorkList and SetupRows own collection anatomy. Use their closed roles, never raw feature rows or borrowed structural classes."
  },
  {
    files: ["src/features/memory/components/MemoryInspector.tsx"],
    forbid: "JSXOpeningElement[name.name='button']",
    message:
      "Memory reference and edit-history actions use ReferenceRow and HistoryRow; their parent owns item spacing."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/layout/**"],
    forbid:
      "JSXOpeningElement[name.name=/^(ReferenceList|ReferenceRow|ReferenceGroup|HistoryRows|HistoryRow|SetupRows|SetupRow|SetupGroupFrame|SetupTriggerFrame|SetupChildren|SetupReset|SetupLabel|SetupValue|SetupRowContent|WorkList|WorkListRow|TaskState|ListState)$/] > JSXAttribute[name.name=/^(className|style|[A-Za-z]*ClassName)$/]",
    message:
      "Collection parents own tracks and sibling geometry. Pass content, semantic roles and interaction handlers without style overrides."
  },

  {
    files: SOURCE,
    ignores: ["src/components/layout/**"],
    forbid:
      "Literal[value=/(^|\\s)(space-switcher(__[a-z-]+)?|sidebar-place__(head|title)|memory-(tree|kids)|memory-place__(bar|content)|memory-notebook__notes|automations-(pill|search)|automation-rail__(hint|loading)|memory-search__hint|spaces-find)(\\s|$)/], Property[key.value='--memory-depth']",
    message:
      "RailPlaceHead, RailContent and RailTree own rail headings, copy and semantic depth. Do not restore a feature-owned recipe."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid: "Literal[value=/(^|\\s)task-peek__(live(-glyph|-label)?|chevron)(\\s|$)/]",
    message:
      "Task's live operation is a ListRow placed by its parent; do not restore its retired row chassis."
  },
  {
    files: ["src/features/memory/components/NotebookRail.tsx"],
    forbid:
      "JSXOpeningElement[name.name=/^(Tabs|SearchInput)$/] > JSXAttribute[name.name='className']",
    message: "The Memory bar's single content slot places both Tabs and SearchInput."
  },
  {
    files: ["src/features/chat/automation/AutomationApprovalCard.tsx"],
    require: "JSXIdentifier[name='ApprovalFrame']",
    message:
      "ApprovalFrame keeps the automation lifecycle host; CardContent through ApprovalDecisionRow owns its capped payload and fixed actions."
  },
  {
    files: ["src/components/workspace/AppMenu.tsx"],
    require: "JSXIdentifier[name='MenuItemScope']",
    message: "AppMenu selects its rail row appearance once through MenuItemScope."
  },
  {
    files: [
      "src/features/chat/components/ComposerToolbar.tsx",
      "src/components/ui/ComposerField.tsx"
    ],
    require: "JSXIdentifier[name='ComposerControls']",
    message:
      "Full and compact composer controls share ComposerControls for their padded slot and spacer."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid:
      "Literal[value=/(^|\\s)board-composer__toolbar(-gap)?(\\s|$)/], TemplateElement[value.raw=/(^|\\s)board-composer__toolbar(-gap)?(\\s|$)/]",
    message: "ComposerControls owns the retired composer toolbar placement and spacer."
  },
  {
    files: ["src/features/automations/components/AutomationDetail.tsx"],
    require: "JSXIdentifier[name='SurfaceBody']",
    message:
      "An ordinary detail page uses SurfaceBody under SurfaceHead; its parent owns content spacing and the scroll edge."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid:
      "Literal[value=/(^|\\s)automation-detail__scroll(\\s|$)/], TemplateElement[value.raw=/(^|\\s)automation-detail__scroll(\\s|$)/]",
    message: "The retired automation page scroller is SurfaceBody, not a feature spacing recipe."
  },
  {
    files: [
      "src/features/spaces/components/SpaceChatsList.tsx",
      "src/features/spaces/components/SpaceActions.tsx",
      "src/features/spaces/components/SpaceAutomationsList.tsx",
      "src/features/spaces/components/SpaceSetup.tsx"
    ],
    forbid: "JSXOpeningElement[name.name=/^(Card|Section|PanelRows)$/]",
    message:
      "A whole-view collection uses SurfaceBody kind=list, which owns its rows, notices, density and scroller. A named content group uses Card; never wrap a whole collection in a second plate."
  },
  {
    files: SOURCE,
    ignores: [
      ...TESTS,
      "src/components/ui/Tooltip.tsx",
      "src/components/domain/preview/usePreview.tsx"
    ],
    forbid:
      "JSXAttribute[name.name='role'][value.value='tooltip'], Property[key.name='role'][value.value='tooltip']",
    message:
      "A card shown on hover over an object is usePreview (components/domain/preview/usePreview.tsx): one card, one source per kind, one cache. A label on hover is Tooltip. Never a second hover card."
  },
  {
    files: SOURCE,
    ignores: [
      ...TESTS,
      "src/components/domain/preview/usePreview.tsx",
      "src/components/ui/ContextMenu.tsx"
    ],
    forbid:
      "JSXElement[openingElement.name.name='AnchoredPopover'] JSXAttribute[name.name=/^on(Mouse|Pointer)(Enter|Leave)$/]",
    message:
      "A popover that holds open while the pointer is on it is a hover card: use usePreview (components/domain/preview/usePreview.tsx), the one card, timing and cache for an object with content."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/domain/preview/**"],
    forbid:
      "ImportDeclaration[source.value=/preview\\/(useHoverPeek|previewSources|AgentLinkPeek)$/]",
    message:
      "Hover timing and preview data belong to usePreview (components/domain/preview/usePreview.tsx): spread its triggerProps and render its card instead of a second timer or loader."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid:
      "CallExpression[callee.name=/^(confirm|prompt|alert)$/], CallExpression[callee.object.name=/^(window|globalThis)$/][callee.property.name=/^(confirm|prompt|alert)$/]",
    message:
      "Ask the owner through lib/desktop/ask.ts (confirmWithOwner, askForText): it draws the shared ConfirmDialog; the window's confirm, prompt and alert do not."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/lib/data/storage.ts"],
    forbid: "Identifier[name=/^(localStorage|sessionStorage)$/]",
    message:
      "Read and write browser storage through lib/data/storage.ts (readStored, writeStored, removeStored): one try/catch and one decode rule."
  },
  {
    files: SOURCE,
    ignores: [
      ...TESTS,
      "src/domain/chat/sessionPresentation.ts",
      "src/api/**",
      "src/features/settings/components/UsageTab.tsx"
    ],
    forbid: "MemberExpression[property.name='session_type']",
    message:
      "Ask domain/chat/sessionPresentation.ts (isConversationSession, isMainChat, isRunCopy, isAgentSession) what kind of session this is; only it and api/ read `session_type`."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/domain/chat/sessionPresentation.ts"],
    forbid:
      "LogicalExpression[operator='&&']:has(CallExpression[callee.name='isConversationSession']):has(:matches(UnaryExpression[operator='!'] > MemberExpression[property.name='space_id'], BinaryExpression[operator=/^[!=]==?$/][left.property.name='space_id'][right.raw='null'], BinaryExpression[operator=/^[!=]==?$/][left.property.name='space_id'][right.type='Identifier'][right.name='undefined']))",
    message:
      "A chat filed in Main is isMainChat (domain/chat/sessionPresentation.ts): it also leaves channels and Main's own chat out. Never pair isConversationSession with a space_id check by hand."
  },
  {
    files: SOURCE,
    ignores: [
      ...TESTS,
      "src/lib/navigation/appDestination.ts",
      "src/app/contextMenuItems.ts",
      "src/components/domain/AskBlock.tsx",
      "src/features/chat/components/ChatQuestions.tsx",
      "src/features/chat/components/QuestionDock.tsx",
      "src/features/chat/components/UserMessage.tsx",
      "src/features/chat/components/HandoffMessage.tsx",
      "src/features/chat/components/ThreadFromRow.tsx",
      "src/features/chat/components/InlineRows.tsx",
      "src/features/chat/lib/openEntryLink.ts",
      "src/features/automations/components/AutomationsHome.tsx",
      "src/features/work/components/TaskMoveChat.tsx",
      "src/features/work/components/TaskPeekSections.tsx"
    ],
    forbid:
      "TemplateElement[value.raw=/arden:(home|space|automation|work|task|session|memory|settings)/], Literal[value=/^arden:(home|space|automation|work|task|session|memory|settings)/], Literal[value='arden:']",
    message:
      "Build an arden: link with appDestinationHref (lib/navigation/appDestination.ts), beside the parser, and test one with isAppDestinationHref."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/features/feedback/FeedbackPanel.tsx"],
    forbid:
      "CallExpression[callee.property.name=/^(addEventListener|removeEventListener|dispatchEvent)$/] Literal[value=/^arden[:-]/], NewExpression[callee.name=/^(Custom)?Event$/] > Literal[value=/^arden[:-]/]",
    message:
      "Name a window event once, as a constant exported by the module that dispatches it (FEEDBACK_EVENT, SESSION_PERMISSION_EVENT); the listener imports it."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/stores/session-sets.ts"],
    forbid:
      "CallExpression[callee.property.name='find']:matches([callee.object.property.name='sessions'], [callee.object.name='sessions']):has(ArrowFunctionExpression BinaryExpression > MemberExpression[property.name='session_id'])",
    message:
      "Find a chat's row with sessionById / selectSettledSession (stores/session-sets.ts), not an inline sessions.find."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/stores/session-sets.ts"],
    forbid:
      "LogicalExpression[operator='??'][left.property.name='pendingSessionId'][right.property.name='currentSessionId']",
    message:
      "The chat the reader is on is selectViewedSessionId (stores/session-sets.ts): the optimistic id, decided in one place."
  },
  {
    files: SOURCE,
    ignores: [
      ...TESTS,
      "src/domain/automation/automationFilters.ts",
      "src/domain/chat/sessionPresentation.ts",
      "src/features/automations/**"
    ],
    forbid:
      "BinaryExpression[right.value='yours']:matches([left.property.name='kind'], [left.expression.property.name='kind'])",
    message:
      "Ask yoursChatId (domain/automation/automationFilters.ts) which of your chats an Automation lives in."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid:
      "Literal[value=/fact-list__span|doc-prop-add|wiki-rename-sheet__body/], TemplateElement[value.raw=/fact-list__span|doc-prop-add|wiki-rename-sheet__body/]",
    message:
      "Facts spans are FactSpan with block or columns kind. Add property uses the shared FactAction row; rename sheet siblings use Stack lg, never a second sheet spacing recipe."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/layout/Layout.tsx", "src/components/layout/Links.tsx"],
    forbid:
      "Literal[value=/(^|\\s)layout-(links|card(?:-block)?)(\\s|__|$)/], TemplateElement[value.raw=/(^|\\s)layout-(links|card(?:-block)?)(\\s|__|$)/]",
    message:
      "Compact destination groups use Links; filled content uses Card and its CardBlock slots. Never draw their structural classes by hand."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/layout/stackAttributes.ts"],
    forbid:
      "Literal[value=/(^|\\s)layout-stack(\\s|$)/], TemplateElement[value.raw=/(^|\\s)layout-stack(\\s|$)/]",
    message:
      "Stack owns its class and attributes through stackAttributes; shared chart/tab anatomy consumes that recipe, never a second markup table."
  },
  {
    files: [
      "src/features/chat/lib/visualization-tip.js",
      "src/features/chat/lib/visualization-charts.js",
      "src/features/chat/lib/visualization-chart-marks.js",
      "src/features/chat/lib/visualization-chart-axes.js",
      "src/features/chat/lib/visualization-chart-cursor.js",
      "src/features/chat/lib/visualization-chart-svg.js"
    ],
    forbid:
      "Literal[value=/^(layout-stack|chart-legend(?:__series)?|chart-key|chart-tip__(?:body|rows|row|total)|chart-plot__(?:body|column))$/], MemberExpression[object.property.name='dataset'][property.name=/^(gap|row|nowrap|align)$/]",
    message:
      "Sandbox chart structure consumes chartPart with the serialized chartPartAttributes and stackAttributes owners; no second geometry or class recipe."
  },
  {
    files: SOURCE,
    ignores: [
      ...TESTS,
      "src/components/layout/ReadingDocument.tsx",
      "src/components/layout/ApprovalCardParts.tsx"
    ],
    forbid:
      "JSXOpeningElement[name.name=/^(ReadingDocument|ApprovalFacts)$/] > :matches(JSXSpreadAttribute, JSXAttribute[name.name=/^(className|style)$/]), ImportSpecifier[imported.name='ReadingDocument'][local.name!='ReadingDocument'], ImportSpecifier[imported.name='ApprovalFacts'][local.name!='ApprovalFacts'], Literal[value=/(^|\\s)layout-(reading-document|approval-facts)(\\s|__|$)/]",
    message:
      "ReadingDocument places properties, notice and body; ApprovalFacts places automation metadata. Use these closed parents, never their structural classes or geometry escapes."
  },
  {
    files: [
      "src/components/layout/ReadingDocument.tsx",
      "src/components/layout/ApprovalCardParts.tsx"
    ],
    forbid:
      "FunctionDeclaration[id.name=/^(ReadingDocument|ApprovalFacts)$/] :matches(RestElement, JSXSpreadAttribute, TSPropertySignature[key.name=/^(className|style)$/])",
    message:
      "ReadingDocument and ApprovalFacts own parent composition through closed semantic slots, without structural prop spreads."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/layout/FactSpan.tsx"],
    forbid:
      "Literal[value=/layout-fact-span/], TemplateElement[value.raw=/layout-fact-span/], ImportSpecifier[imported.name='FactSpan'][local.name!='FactSpan'], JSXOpeningElement[name.name='FactSpan'] > :matches(JSXSpreadAttribute, JSXAttribute[name.name=/^(className|style)$/])",
    message:
      "Use the closed FactSpan component by its own name; no raw span markup, alias, className, style or prop spread."
  },
  {
    files: ["src/components/layout/FactSpan.tsx"],
    forbid: "RestElement, JSXSpreadAttribute, TSPropertySignature[key.name=/^(className|style)$/]",
    message:
      "FactSpan owns its layout through closed block/columns modes and the shared Reveal, without per-site overrides."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/ui/FactList.tsx"],
    forbid:
      "ImportSpecifier[imported.name='FactList'][local.name!='FactList'], ImportSpecifier[imported.name='FactField'][local.name!='FactField'], ImportSpecifier[imported.name='FactValue'][local.name!='FactValue'], ImportSpecifier[imported.name='FactAction'][local.name!='FactAction'], JSXOpeningElement[name.name=/^(FactList|FactField|FactValue|FactAction)$/] > :matches(JSXSpreadAttribute, JSXAttribute[name.name=/^(className|style)$/]), Literal[value=/(^|\\s)fact-(field|value)(\\s|$)/], TemplateElement[value.raw=/(^|\\s)fact-(field|value)(\\s|$)/]",
    message:
      "FactList, FactField, FactValue and FactAction own fact structure. Use their closed semantic props by the exported name, without aliases, classes, styles or spreads."
  },
  {
    files: ["src/components/ui/FactList.tsx"],
    forbid:
      "FunctionDeclaration[id.name=/^(FactList|FactField|FactValue)$/] :matches(RestElement, JSXSpreadAttribute, TSPropertySignature[key.name=/^(className|style)$/], TSTypeReference[typeName.name='HTMLAttributes'])",
    message:
      "Keep FactList, FactField and FactValue closed; Fact, FactChip and FactChips separately retain their DOM and interaction attributes."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/ui/FactList.tsx"],
    forbid:
      "JSXOpeningElement[name.name='FactValueContext'], ImportSpecifier[imported.name='FactValueContext'][local.name!='FactValueContext']",
    message:
      "Fact alone declares the compact value context. SourceList consumes it; features never select source geometry per producer."
  },
  {
    files: ["src/components/ui/Properties.tsx"],
    forbid:
      "JSXOpeningElement[name.name=/^(Card|Chip)$/], JSXAttribute[name.name='className'][value.value=/doc-prop-(editable|edit-input|value|content)/], JSXOpeningElement[name.name='Section'] > JSXAttribute[name.name='label'][value.value='Page details'], JSXOpeningElement[name.name='Fact'] > JSXAttribute[name.name='lead'], JSXOpeningElement[name.name='SourceReferences'] > JSXAttribute[name.name=/^(presentation|className|style)$/]",
    message:
      "Properties uses one document Section and FactList: row/field/pill owners supply hover, editing and actions. Do not restore boxed Page details, type icons, per-value field paint or plus chips."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/ui/FactList.tsx"],
    forbid:
      "JSXOpeningElement[name.name=/^(dl|dt|dd)$/], JSXAttribute[name.name='className'][value.value=/(^|\\s)(fact-list|fact)(\\s|$)/]",
    message:
      "Key/value rows are FactList and Fact (components/ui/FactList.tsx): one label column rule, values that wrap, truncate or sit as code by kind. Do not draw a dl or a label/value grid of your own."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/layout/Layout.tsx"],
    forbid:
      "JSXAttribute[name.name='className'][value.value=/(^|\\s)(panel-section|settings-section|layout-section)/], Literal[value=/(^|\\s)(panel-section|settings-section|layout-section|space-look__(section|label)|settings-surface-block|settings-space-(band|top))(\\s|__|$)/]",
    message:
      "A titled section is Section (components/layout/Layout.tsx): its label on the text line, its fact, its one control, its fold and its foot are one component. Do not borrow its class or draw a section head of your own."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/hooks/useMutationState.ts"],
    forbid:
      "VariableDeclarator[init.callee.name='useState'][id.type='ArrayPattern']:matches([id.elements.0.name=/^(busy|saving|pending|deleting|submitting|sending|\\w+(Busy|Saving|Pending))$/]:matches([init.arguments.length=0], [init.arguments.0.value=false]), [id.elements.0.name=/^(error|failure|\\w+Error)$/]:matches(:not([init.typeArguments]), [init.typeArguments.params.0]:has(TSStringKeyword)):matches([init.arguments.length=0], [init.arguments.0.value=null], [init.arguments.0.name='undefined']))",
    message:
      "A busy flag or an error line for an async action is hooks/useMutationState: run or runAs for busy (one flag, or a key per row), error for the line, fail for one set from a load or a non-throwing failure, onError for a notice. Do not write a [busy, setBusy] or [error, setError] pair."
  }
];
