const iconButton =
  "JSXElement[openingElement.name.name='Button']:has(JSXAttribute[name.name='iconOnly']:not([value.expression.value=false]))";
const iconRow = `JSXElement:has(> ${iconButton} ~ ${iconButton})`;
const classNameHas = (pattern) => [
  `:has(> JSXOpeningElement:has(JSXAttribute[name.name='className'] Literal[value=${pattern}]))`,
  `:has(> JSXOpeningElement:has(JSXAttribute[name.name='className'] TemplateElement[value.raw=${pattern}]))`
];
// The same test as a selector of its own. It names `JSXElement`, the only node with a
// JSXOpeningElement child: a bare `:has` is tried on every node of every file.
const elementWithClassName = (pattern) => classNameHas(pattern).map((has) => `JSXElement${has}`);

const zLiteral = "/\\bz-(?:\\d+|\\[\\d+\\])/";

/** @type {import("../lint.contracts.mjs").SourceContract[]} */
export default [
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/**/*.test.tsx"],
    forbid:
      "JSXElement[openingElement.name.name='SurfaceHead'] JSXAttribute[name.name='actions'] JSXOpeningElement[name.name='Tabs']",
    message: "SurfaceHead puts navigation Tabs in nav; actions are for buttons."
  },
  {
    files: ["src/components/domain/space-mark/**/*.{ts,tsx}"],
    ignores: ["src/components/domain/space-mark/caustic.worker.ts"],
    forbid:
      "MemberExpression[property.name=/^(getContext|transferFromImageBitmap|transferToImageBitmap)$/]",
    message:
      "Space-mark GPU work, including bitmap presentation, belongs in caustic.worker.ts; renderer GPU synchronization stalls input."
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: [
      "src/components/ui/Skeleton.tsx",
      "src/features/chat/components/TurnPhase.tsx",
      "src/features/chat/components/AnsweredFold.tsx",
      "src/features/chat/components/Messages.tsx",
      "src/features/settings/components/models/SearchModelSection.tsx",
      "src/lib/navigation/preparedRoute.tsx",
      "src/lib/navigation/workspaceRoutes.ts"
    ],
    forbid:
      "JSXText[value=/^\\s*Loading\\b/], :matches(Literal[value=/^Loading\\b/], TemplateElement[value.raw=/^Loading\\b/]):not(JSXAttribute[name.name=/[Ll]abel$/] *)",
    message:
      'A "Loading …" line is not a loading state: a block is <Skeleton>, an inline wait is <Spinner>, a region is <LoadingMark label="Loading …">. Only an accessible name (label, aria-label) says the words.'
  },
  {
    files: ["src/**/*.tsx"],
    ignores: [
      "src/**/*.test.tsx",
      "src/components/ui/ModalScrim.tsx",
      "src/features/onboarding/tour/Tour.tsx"
    ],
    forbid:
      "Literal[value=/(?:^|[\\s-])(?:scrim|backdrop)(?![\\w-])/], TemplateElement[value.raw=/(?:^|[\\s-])(?:scrim|backdrop)(?![\\w-])/], JSXAttribute[name.name=/^data-.*(?:scrim|backdrop)/]",
    message:
      "The window has one backdrop, the shared ModalScrim: open a Dialog (components/ui/Dialog.tsx) instead of drawing a scrim or backdrop."
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/**/*.test.tsx"],
    forbid:
      "JSXElement[openingElement.name.name='Button'] JSXElement[openingElement.name.name=/^(?:Kbd|MenuShortcut)$/]",
    message:
      "No key chip inside a button's label: pass `shortcut` to <Button> and the hint shows it (lib/shell/shortcuts.ts keys, Kbd in the tooltip)."
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/**/*.test.tsx"],
    forbid:
      "Literal[value=/(?:group|peer)-(?:hover|focus|focus-within|focus-visible)(?:\\/[\\w-]+)?:(?:opacity|pointer-events)-/], TemplateElement[value.raw=/(?:group|peer)-(?:hover|focus|focus-within|focus-visible)(?:\\/[\\w-]+)?:(?:opacity|pointer-events)-/]",
    message:
      "A control shown on hover is data-reveal inside a data-reveal-scope (design/foundation.css), not a group-hover opacity class."
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/**/*.test.tsx", "src/components/ui/CodeBlock.tsx"],
    forbid:
      "Literal[value=/\\bcode-block(?:-[a-z]+)?\\b/], TemplateElement[value.raw=/\\bcode-block\\b/]",
    message:
      "Fenced code is a CodeBlock (components/ui/CodeBlock.tsx): one block, one chrome; do not draw a second."
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/**/*.test.tsx"],
    forbid:
      "BinaryExpression[operator='>'][left.property.name='scrollHeight'][right.property.name='clientHeight'], BinaryExpression[operator='>'][left.property.name='scrollHeight'][right.left.property.name='clientHeight']",
    message:
      'Content that folds behind "Show more" is a ClampedText (or useClampedText): one measure, one fade, no code block cut in two.'
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/**/*.test.tsx"],
    forbid: `${iconRow}:not([openingElement.name.name='Toolbar'])${classNameHas(
      "/\\barden-icon-row\\b/"
    )
      .map((has) => `:not(${has})`)
      .join("")}`,
    message:
      'Two or more adjacent icon-only Buttons are a row: give their parent className "arden-icon-row" (the one gap, --icon-row-gap), a Toolbar (its gap is the same), or opt out with a comment saying why this row differs.'
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/**/*.test.tsx"],
    forbid: classNameHas("/\\b(?:gap|space-x)-/")
      .map((has) => `${iconRow}${has}`)
      .join(", "),
    message:
      'A row of adjacent icon-only Buttons takes its gap from "arden-icon-row" (--icon-row-gap): no gap-* or space-x-* utility on it.'
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/**/*.test.tsx", "src/components/workspace/RailRow.tsx"],
    forbid: elementWithClassName("/\\bworkspace-rail__(?:session|nav-row)(?![\\w-])/").join(", "),
    message:
      "A rail row is a RailRow (components/workspace/RailRow.tsx): it owns workspace-rail__session / __nav-row on the list row. Pass className only for a variant."
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/**/*.test.tsx"],
    forbid:
      ":matches(JSXElement[openingElement.name.name=/^(ListRow|RailRow|NavRow|MenuItem|ContextMenuItem|MenuFieldRow)$/]) JSXAttribute[name.name=/^(trailing|meta|cell|end|leading|children)$/] JSXOpeningElement[name.name=/^(Kbd|RowShortcut|MenuShortcut)$/], :matches(JSXElement[openingElement.name.name=/^(ListRow|RailRow|NavRow|MenuItem|ContextMenuItem|MenuFieldRow)$/]) > JSXElement[openingElement.name.name=/^(Kbd|RowShortcut|MenuShortcut)$/]",
    message:
      "A shortcut at a row's end is the row's `shortcut` prop (RowShortcut / MenuShortcut, components/ui/Kbd.tsx), not a Kbd in trailing/meta/end or among its children."
  },
  {
    files: ["src/**/*.tsx"],
    ignores: [
      "src/**/*.test.tsx",
      "src/components/ui/Kbd.tsx",
      "src/components/ui/MenuItem.tsx",
      "src/components/ui/ListRow.tsx",
      "src/components/workspace/RailRow.tsx"
    ],
    forbid: "JSXOpeningElement[name.name=/^(MenuShortcut|RowShortcut)$/]",
    message:
      "MenuShortcut and RowShortcut are drawn by their rows: pass `shortcut` to MenuItem / ContextMenuItem / MenuFieldRow, ListRow or RailRow."
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/**/*.test.tsx"],
    forbid: elementWithClassName("/\\brounded-\\[calc\\(/").join(", "),
    message:
      "A corner is never a sum in a class: a child of a padded surface wears var(--r-inner) (the surface states --surface-radius and --surface-inset, design/foundation.css, Nested corners)."
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/**/*.test.tsx", "src/components/ui/ListRow.tsx"],
    forbid: elementWithClassName("/(^|\\s)list-row(\\s|$)/").join(", "),
    message:
      'Wear the list row through ListRow, or LIST_ROW (components/ui/ListRow.tsx) on a host that draws its own element: a bare "list-row" class does not load the chassis sheet.'
  },
  {
    files: ["src/features/settings/**/*.{ts,tsx}"],
    ignores: ["src/**/*.test.{ts,tsx}"],
    forbid:
      "JSXAttribute[name.name=/^(hint|intro)$/], Property[key.name=/^(hint|intro)$/], TSPropertySignature[key.name=/^(hint|intro)$/]",
    message:
      "A Settings row is a name and a control: no hint or intro text. Put a fact (a status, a date, a count) in `detail`."
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/**/*.test.tsx", "src/components/ui/Dialog.tsx"],
    forbid:
      "Program:has(ImportDeclaration[source.value='@/components/ui/Dialog']) JSXOpeningElement[name.name=/^(header|footer)$/]",
    message:
      "A Dialog's header and footer are its `header` and `footer` props (components/ui/Dialog.tsx): do not draw a <header> or <footer> in a file that renders a Dialog."
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/**/*.test.tsx", "src/components/ui/Dialog.tsx"],
    forbid: [
      "JSXOpeningElement[name.name=/^(Dialog|PageModal)$/] > JSXAttribute[name.name='size'] > Literal[value!=/^(sm|md|lg|xl|xxl|fit)$/]",
      ...elementWithClassName("/(?:^|\\s)dialog(?:\\s|$)/")
    ].join(", "),
    message:
      "A dialog takes size sm | md | lg | xl | xxl (components/ui/Dialog.tsx) and nothing else sets its width; the .dialog panel is drawn only by Dialog."
  },
  {
    files: ["src/**/*.tsx"],
    forbid: [
      "Literal[value=/\\bfont-\\[\\d|\\btext-\\[\\d+(?:\\.\\d+)?px\\]|\\btracking-\\[[-.\\d]+(?:em)?\\]|\\bleading-\\[\\d+(?:\\.\\d+)?\\]/]",
      "TemplateElement[value.raw=/\\bfont-\\[\\d|\\btext-\\[\\d+(?:\\.\\d+)?px\\]|\\btracking-\\[[-.\\d]+(?:em)?\\]|\\bleading-\\[\\d+(?:\\.\\d+)?\\]/]"
    ].join(", "),
    message:
      "Type stays on the semantic ladder: no arbitrary font-[…], text-[…px], tracking-[…] or leading-[…] utility."
  },
  {
    files: [
      "src/components/workspace/WorkspaceRouteHost.tsx",
      "src/features/automations/components/AutomationsModal.tsx",
      "src/features/memory/components/MemorySurface.tsx",
      "src/features/home/components/Home.tsx"
    ],
    forbid:
      "JSXIdentifier[name='PageEntrance'], Identifier[name=/^(PageEntrance|RISE_IN|CONTENT_SWAP_VARIANTS)$/]",
    message:
      "No staged entrance inside a page: the route host's cross-dissolve is the whole entrance."
  },
  {
    files: ["src/features/memory/components/MemorySurface.tsx"],
    forbid: "Identifier[name='SHEET_ENTER_TRANSITION']",
    message: "Memory enters on the route host's cross-dissolve, never a sheet's rise."
  },
  {
    files: ["src/components/workspace/WorkspaceRouteHost.tsx"],
    forbid: "Identifier[name='AnimatePresence'], JSXIdentifier[name='AnimatePresence']",
    message: "The route host cross-fades a DOM snapshot, never a presence-held live page."
  },
  {
    files: ["src/components/workspace/WorkspaceStage.tsx"],
    require:
      "CallExpression[callee.name='animate'] > ConditionalExpression[test.name='drawerMoved'][consequent.name='drawerTransition'] > Identifier[name='FURNITURE_TRANSITION']",
    message:
      "The stage recentres on FURNITURE_TRANSITION, or on the drawer's transition when the sidebar collapses or expands."
  },
  {
    files: ["src/components/workspace/WorkspaceStage.tsx"],
    require:
      "CallExpression[callee.property.name='querySelector'][arguments.0.value='.board-chat__lane']",
    message:
      "The stage measures its centre from the chat lane (.board-chat__lane) when there is one."
  },
  {
    files: ["src/components/ui/TabPanels.tsx"],
    forbid: "Property[key.name=/^(x|y|filter|height|width)$/]",
    message: "TabPanels swaps by opacity only: no x, y, filter, height or width."
  },
  {
    files: [
      "src/features/memory/components/ArtifactMemoryView.tsx",
      "src/features/automations/components/AutomationsModal.tsx",
      "src/features/settings/components/SettingsModal.tsx"
    ],
    forbid:
      "Identifier[name=/^Panel(Left|Right)(Close|Open)$/], JSXIdentifier[name=/^Panel(Left|Right)(Close|Open)$/]",
    message: "A rail's toggle is the shared SidebarToggle, never its own panel glyphs."
  },
  {
    files: ["src/components/workspace/ShellNav.tsx"],
    require: "CallExpression[callee.name='goBack']",
    message: "The shell's Back walks route history (goBack)."
  },
  {
    files: ["src/components/workspace/ShellNav.tsx"],
    require: "CallExpression[callee.name='goForward']",
    message: "The shell's Forward walks route history (goForward)."
  },
  {
    files: ["src/components/domain/ThemeToggle.tsx"],
    forbid:
      "ImportDeclaration[source.value=/^motion(\\/|$)/], JSXMemberExpression[object.name='motion']",
    message: "ThemeToggle draws no motion of its own: the shared IconSwap owns the glyph bridge."
  },
  {
    files: ["src/components/ui/ConfirmAction.tsx"],
    require: "JSXOpeningElement[name.name='AnchoredPopover']",
    message: "ConfirmAction asks in the shared AnchoredPopover."
  },
  {
    files: ["src/components/ui/ConfirmAction.tsx"],
    forbid:
      "CallExpression[callee.name='setInterval'], CallExpression[callee.property.name='setInterval']",
    message: "ConfirmAction never counts down: no interval timer."
  },
  {
    files: ["src/components/ui/MarkdownRenderer.tsx"],
    require:
      "SpreadElement > MemberExpression[object.name='PRE_COMPONENTS'] > ConditionalExpression.property[test.name='blockRenderer'][consequent.value='streaming'][alternate.value='settled']",
    message:
      "Markdown's pre components come from PRE_COMPONENTS: streaming while a block renderer runs, else settled."
  },
  {
    files: ["src/components/ui/TabPanels.tsx"],
    forbid:
      "JSXOpeningElement[name.name=/^(AnimatePresence|motion\\.)/], JSXOpeningElement[name.object.name='motion']",
    message:
      "TabPanels renders one view and fades it in with .tab-panel-in; no AnimatePresence or motion exits."
  },
  {
    files: ["src/components/ui/TabPanels.tsx"],
    forbid: "Identifier[name=/^CONTENT_SWAP/]",
    message: "The content-swap recipe is retired: TabPanels is the route fade."
  },
  {
    files: ["src/components/ui/Slider.tsx"],
    forbid: "ImportDeclaration[source.value=/^motion(\\/|$)/], Identifier[name='SPRING_SLIDER']",
    message:
      "The slider's motion is CSS (--slider-fill-x on --motion-base), never motion/react or a slider spring."
  },
  {
    files: ["src/components/ui/MarkdownRenderer.tsx"],
    require:
      "JSXOpeningElement[name.name='ErrorBoundary']:has(JSXAttribute[name.name='label'][value.value='markdown']):has(JSXAttribute[name.name='resetKey'] > JSXExpressionContainer > Identifier[name='source']):has(JSXAttribute[name.name='fallback'] ArrowFunctionExpression > JSXElement JSXExpressionContainer > Identifier[name='source'])",
    message:
      'The markdown pipeline sits in an ErrorBoundary labelled "markdown", reset by the source text, whose fallback draws that source.'
  },
  {
    files: ["src/components/ui/BlurSwap.tsx"],
    require: "CallExpression[callee.name='useReducedMotionConfig']",
    message: "BlurSwap honours the reduced-motion setting (useReducedMotionConfig)."
  },
  {
    files: [
      "src/components/ui/Button.tsx",
      "src/components/ui/SearchInput.tsx",
      "src/components/domain/SidebarToggle.tsx",
      "src/features/chat/components/AssistantMessage.tsx",
      "src/features/chat/components/Chat.tsx",
      "src/features/chat/components/MessageActions.tsx"
    ],
    forbid:
      "Identifier[name='strokeWidth'], JSXIdentifier[name='strokeWidth'], Literal[value=/strokeWidth/]",
    message:
      "A shared control passes its icons through: the stroke is IconContext's, never restated here."
  },
  {
    files: ["src/components/ui/SwitchControl.tsx"],
    forbid: "TSPropertySignature[key.name='size'], JSXAttribute[name.name='data-size']",
    message:
      "The switch has one geometry (32 × 18); a second size would change every shipped surface at once."
  },
  {
    files: ["src/components/ui/SwitchControl.tsx"],
    forbid: "JSXAttribute[name.name='onPointerMove'], Identifier[name='SPRING_LAYOUT']",
    message:
      "The switch toggles on click and its knob moves by the CSS transition: no drag, no spring."
  },
  {
    files: ["src/components/ui/Tabs.tsx"],
    forbid: "JSXAttribute[name.name='layoutId'], JSXMemberExpression[object.name='motion']",
    message:
      "Tab geometry is measured and committed at once; only the indicator's CSS transform travels. No motion layout animation."
  },
  {
    files: ["src/components/ui/Tabs.tsx"],
    forbid: "JSXOpeningElement[name.name='button'] > JSXAttribute[name.name='title']",
    message: "A tab's title raises the house Tooltip, never the native OS bubble."
  },
  {
    files: [
      "src/components/ui/Tabs.tsx",
      "src/components/ui/RawDiffRenderer.tsx",
      "src/components/ui/Slider.tsx",
      "src/components/workspace/SidebarResizeHandle.tsx",
      "src/components/workspace/WorkspaceResizeHandle.tsx",
      "src/components/workspace/RightPanelResizeHandle.tsx",
      "src/features/chat/components/ApprovalBanner.tsx",
      "src/hooks/useDragWidth.ts",
      "src/app/App.tsx",
      "src/app/overlays.tsx",
      "src/app/shell/WorkspaceShell.tsx"
    ],
    forbid: [
      `Literal[value=${zLiteral}]`,
      `TemplateElement[value.raw=${zLiteral}]`,
      "Property[key.name='zIndex'][value.type='Literal']",
      "Property[key.name='zIndex'] > BinaryExpression[operator='-']"
    ].join(", "),
    message: "Stack on the named depth tokens (var(--z-…)), never a raw z-index."
  },
  {
    files: ["src/components/ui/RawDiffRenderer.tsx"],
    forbid:
      "ImportDeclaration[source.value=/^@pierre\\/diffs/], ImportExpression[source.value=/^@pierre\\/diffs/]",
    message: "The raw diff is drawn here; the rejected @pierre/diffs renderer stays out."
  },
  {
    files: ["src/components/ui/AnchoredPopover.tsx"],
    require: "Property[key.name='transition'] > Identifier[name='EXIT_FAST']",
    message:
      "The popover leaves on the shared fast exit (transition: EXIT_FAST), like the Composer selectors."
  },
  {
    files: ["src/components/ui/AnchoredPopover.tsx"],
    require: "Identifier[name='POSE_PORTALED_POPOVER_IN']",
    message: "The popover enters from the shared portaled pose (POSE_PORTALED_POPOVER_IN)."
  },
  {
    files: ["src/components/ui/AnchoredPopover.tsx"],
    require: "CallExpression[callee.name='useReducedMotionConfig']",
    message: "The popover honours reduced motion (useReducedMotionConfig)."
  },
  {
    files: ["src/components/domain/ModelPickers.tsx"],
    forbid: [
      "Identifier[name=/^(ModelReasoningPicker|ReasoningMenu|ComposerModelConfigPicker|FixedLane)$/]",
      "JSXAttribute[name.name='autoHighlight']",
      "Literal[value=/model-picker__effort-(menu|option)|composer-model-(row|menu)|model-picker__chevron|active:scale-\\[0\\.97\\]|data-starting-style:scale-\\[0\\.98\\]/]",
      "TemplateElement[value.raw=/model-picker__effort-(menu|option)|composer-model-(row|menu)|model-picker__chevron|active:scale-\\[0\\.97\\]|data-starting-style:scale-\\[0\\.98\\]/]"
    ].join(", "),
    message:
      "One model picker: no two-field or reasoning-menu picker, no auto-highlight, no retired menu rows, no local press scale."
  },
  {
    files: ["src/components/domain/ModelPickers.tsx"],
    forbid: "TSPropertySignature[key.name='appearance'][optional=true]",
    message: "ModelPicker's appearance is required: every host says field or row."
  },
  {
    files: ["src/components/domain/ModelPickers.tsx"],
    require:
      "VariableDeclarator[id.name='PICKER_POSITIONING']:has(Property[key.name='sideOffset'][value.value=6]):has(Property[key.name='collisionPadding'][value.value=16]):has(Property[key.name='side'][value.value='flip'])",
    message:
      "The picker positions like AnchoredPopover: sideOffset 6, collisionPadding 16, side flip."
  },
  {
    files: ["src/components/ui/Collapse.tsx"],
    forbid: "Identifier[name='gridTemplateRows'], Literal[value=/grid-template-rows/]",
    message: "Collapse never animates grid rows: the reveal is a clip-path wipe."
  },
  {
    files: ["src/components/ui/Collapse.tsx"],
    forbid: "Literal[value=/overflow-hidden/]",
    message: "Collapse clips only vertically while it moves (overflow-y-clip), never its sides."
  },
  {
    files: ["src/components/ui/Collapse.tsx"],
    require: "Property[key.name='clipPath']",
    message: "Collapse reveals with a clip-path wipe."
  },
  {
    files: ["src/components/ui/Collapse.tsx"],
    require: "JSXOpeningElement[name.name='PopPresence']",
    message:
      "The reveal's presence pops the leaving panel out of layout (PopPresence), so siblings never wait on it."
  },
  {
    files: ["src/components/ui/Toaster.tsx"],
    require:
      "ImportDeclaration[source.value='sonner'] ~ ImportDeclaration[source.value='sonner/dist/styles.css']",
    message: "The toaster is Sonner's, and imports sonner/dist/styles.css even with its chrome off."
  },
  {
    files: ["src/components/ui/Toaster.tsx"],
    require:
      "JSXAttribute[name.name='toastOptions'] Property[key.name='unstyled'][value.value=true]",
    message: "Sonner's own chrome is off (toastOptions.unstyled): the card is Arden's."
  },
  {
    files: [
      "src/components/ui/Toaster.tsx",
      "src/components/ui/ArdenToastCard.tsx",
      "src/lib/toast/toast.tsx"
    ],
    forbid:
      "JSXAttribute[name.name=/^(data-blocked|disabled)$/], Literal[value='data-blocked'], Identifier[name=/^(useHasBlockingOverlay|hasBlockingOverlay|Infinity)$/]",
    message:
      "A card behind a blocking overlay is a normal card: never blocked, disabled (the global :disabled dims it) or held past TOAST_LIFETIME_MS."
  },
  {
    files: [
      "src/components/ui/Toaster.tsx",
      "src/components/ui/ArdenToastCard.tsx",
      "src/lib/toast/toast.tsx"
    ],
    forbid:
      "Identifier[name=/^(TOAST_CEILING_MS|stackKey)$/], CallExpression[callee.property.name='matches'][arguments.0.value=':hover']",
    message: "Sonner pauses and resumes a hovered card's timer; no DOM-read hover or ceiling timer."
  },
  {
    files: ["src/**/*.tsx"],
    ignores: [
      "src/**/*.test.tsx",
      "src/components/ui/InlineError.tsx",
      "src/components/ui/Callout.tsx",
      "src/features/service-status/ServiceCantStart.tsx",
      "src/features/chat/components/SimpleMessages.tsx"
    ],
    forbid: "JSXAttribute[name.name='role'] Literal[value='alert']",
    message:
      "A notice is InlineError or Callout. Only the documented pre-shell ServiceCantStart and rich transcript ErrorMessage roles declare their own alert."
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/components/ui/Kbd.tsx"],
    forbid: "JSXOpeningElement[name.name='kbd']",
    message: "A keyboard key is <Kbd> (components/ui/Kbd.tsx), never a bare <kbd>."
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/components/ui/Spinner.tsx"],
    forbid: "JSXAttribute[name.name='spin'][value.value='loader']",
    message: "A spinning ring is <Spinner> (components/ui/Spinner.tsx)."
  },
  {
    files: ["src/**/*.tsx"],
    forbid:
      "JSXAttribute[name.name='size'][value.type='JSXExpressionContainer'][value.expression.type='Literal'][value.expression.raw=/^[0-9.]+$/], JSXAttribute[name.name='size'] ConditionalExpression > Literal[raw=/^[0-9.]+$/]",
    message: "Icon and mark sizes come from ICON (lib/theme/icons.ts), never a number."
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/format/shortcut.ts", "src/lib/format/accelerator.ts"],
    forbid: "Literal[regex.pattern=/[⌘⇧⌥⌃]/]",
    message: "Splitting a shortcut into keycaps is shortcutKeys() in lib/format/shortcut.ts."
  },
  {
    files: ["src/**/*.tsx"],
    ignores: [
      "src/components/ui/Badge.tsx",
      "src/components/ui/Chip.tsx",
      "src/components/ui/StatusMark.tsx",
      "src/components/ui/Slider.tsx",
      "src/features/chat/components/InlineFigures.tsx",
      "src/components/ui/AgentCursor.tsx",
      "src/components/workspace/UpdatePill.tsx",
      "src/features/chat/components/HeaderPanelButton.tsx",
      "src/features/chat/browser/BrowserPagesControl.tsx",
      "src/features/computer/ComputerControl.tsx",
      "src/features/automations/components/AutomationsPlaceHead.tsx",
      "src/features/chat/components/TriageChip.tsx"
    ],
    forbid:
      "JSXAttribute[name.name='className'] :matches(Literal[value=/(?:^|\\s)(?!(?:rounded|border|bg|text|ring|outline|shadow|fill|stroke)-)[a-z][a-z0-9]*(?:[-_]+[a-z0-9]+)*(?:__|-)(?:tag|pill|chip|badge|dot)(?![\\w-])/], TemplateElement[value.raw=/(?:^|\\s)(?!(?:rounded|border|bg|text|ring|outline|shadow|fill|stroke)-)[a-z][a-z0-9]*(?:[-_]+[a-z0-9]+)*(?:__|-)(?:tag|pill|chip|badge|dot)(?![\\w-])/])",
    message:
      "A label chip is <Badge> (static) or <Chip> (pressable); a status dot, word or glyph is <StatusMark>. Do not name a tag, pill, chip, badge or dot class of your own."
  },
  {
    files: ["src/**/*.ts"],
    ignores: ["src/features/browser/lib/cursorTheme.ts"],
    forbid:
      "AssignmentExpression[left.property.name='className'] > Literal[value=/(?:^|\\s)(?!(?:rounded|border|bg|text|ring|outline|shadow|fill|stroke)-)[a-z][a-z0-9]*(?:[-_]+[a-z0-9]+)*(?:__|-)(?:tag|pill|chip|badge|dot)(?![\\w-])/], VariableDeclarator[id.name=/(?:ClassName|_CLASS)$/] Literal[value=/(?:^|\\s)(?!(?:rounded|border|bg|text|ring|outline|shadow|fill|stroke)-)[a-z][a-z0-9]*(?:[-_]+[a-z0-9]+)*(?:__|-)(?:tag|pill|chip|badge|dot)(?![\\w-])/]",
    message:
      "A label chip is <Badge> (static) or <Chip> (pressable); a status dot, word or glyph is <StatusMark>. Do not name a tag, pill, chip, badge or dot class of your own."
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/**/*.test.{ts,tsx}", "src/components/ui/InlineEditField.tsx"],
    forbid:
      "JSXOpeningElement[name.name='input']:has(JSXAttribute[name.name='aria-label'][value.value=/^(?:(?:chat|automation|space|task|page|artifact|tab|file|folder|skill) )?(?:name|title)$/i]), JSXAttribute[name.name='className'] Literal[value=/(?:^|\\s)inline-edit(?:\\s|$)/]",
    message:
      "Edit a name or title in place with <InlineEditField> (components/ui/InlineEditField.tsx) inside an `.inline-edit-host` row: one field that fills the row, no inner box. Do not style an <input> of your own for it."
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/**/*.test.{ts,tsx}", "src/components/ui/Meter.tsx"],
    forbid:
      "JSXOpeningElement[name.name=/^[a-z]/] > JSXAttribute[name.name='role'] Literal[value=/^(?:progressbar|meter)$/], JSXAttribute[name.name='className'] Literal[value=/(?:^|\\s)[a-z][a-z0-9]*(?:[-_]+[a-z0-9]+)*(?:__|-)(?:meter|progress-bar|plan-bar)(?![\\w-])/]",
    message:
      "A bar for an amount is <Meter> (a level or a progress, value and max, tone from the status tokens) or <SegmentedMeter> (components/ui/Meter.tsx); do not write a progressbar role or a meter or plan-bar class of your own."
  },
  {
    files: ["src/**/*.tsx"],
    ignores: [
      "src/**/*.test.{ts,tsx}",
      "src/components/ui/Checkbox.tsx",
      "src/components/ui/SwitchControl.tsx"
    ],
    forbid:
      "JSXOpeningElement[name.name=/^[a-z]/] > JSXAttribute[name.name='type'][value.value='checkbox'], JSXOpeningElement[name.name=/^[a-z]/] > JSXAttribute[name.name='role'][value.value='switch'], JSXAttribute[name.name='className'] Literal[value=/(?:^|\\s)arden-checkbox(?![\\w-])/]",
    message:
      'A tick box is <Checkbox> and an on/off setting is <SwitchControl> (components/ui); do not write an input type="checkbox", a role="switch" button or an arden-checkbox class of your own.'
  },
  {
    files: ["src/**/*.tsx"],
    ignores: [
      "src/**/*.test.{ts,tsx}",
      "src/components/ui/Input.tsx",
      "src/components/ui/Textarea.tsx",
      "src/components/ui/NoteField.tsx",
      "src/components/ui/ComposerField.tsx",
      "src/components/ui/Checkbox.tsx",
      "src/components/ui/InlineEditField.tsx",
      "src/components/ui/FindBar.tsx",
      "src/components/ui/Slider.tsx",
      "src/components/ui/ApprovalMail.tsx",
      "src/components/domain/AskBlock.tsx",
      "src/features/chat/components/Composer.tsx",
      "src/features/browser/components/BrowserPane.tsx",
      "src/features/memory/components/MemoryEditor.tsx",
      "src/features/automations/components/AutomationInstructions.tsx",
      "src/features/work/components/TaskEvidence.tsx"
    ],
    forbid: "JSXOpeningElement[name.name=/^(input|textarea)$/]",
    message:
      "A text field is <Input> (<SearchInput> for a search) or <Textarea> (components/ui); a bare <input> or <textarea> is only for a field with no box of its own, listed in contracts/components.mjs."
  },
  {
    files: [
      "src/components/ui/ListRow.tsx",
      "src/components/layout/Layout.tsx",
      "src/components/ui/DocumentTabs.tsx",
      "src/components/ui/Button.tsx"
    ],
    forbid: "JSXOpeningElement[name.name=/^[a-z]/] > JSXAttribute[name.name='title']",
    message:
      "A cut label shows whole in the Tooltip (hooks/useTruncated); a native title attribute is a second recipe. Words for a control go through Button's tooltip."
  }
];
