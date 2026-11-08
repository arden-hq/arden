const SOURCE = ["src/**/*.{ts,tsx}"];
const TESTS = ["src/**/*.test.{ts,tsx}"];

const CARD_PART_CLASSES =
  "/(^|\\s)(card-(head|foot)(__(source|when|end))?|ask-block__(head|source|when|acts|spacer)|shortcut-card__(head|tile|label|foot|actions)|board-capability__head|approval-card__(foot|inset)|approval-document__actions|approval-edit__(eyebrow|head)|proposal-offer__bar)(\\s|$)/";
const DOCK_FEET = [
  "src/components/domain/ConnectionRequest.tsx",
  "src/components/domain/AskBlock.tsx",
  "src/components/domain/FocusAsk.tsx",
  "src/components/domain/ProposalRow.tsx",
  "src/features/chat/components/ApprovalBanner.tsx",
  "src/features/chat/components/SiteSecretCard.tsx",
  "src/features/chat/automation/AutomationApprovalCard.tsx"
];
const DOCK_HEADS = [
  "src/components/layout/ApprovalCardParts.tsx",
  "src/features/chat/components/CapabilityCard.tsx",
  "src/components/ui/AskShell.tsx",
  "src/features/chat/components/QuestionDock.tsx",
  "src/components/domain/TaskApproval.tsx",
  "src/features/chat/components/ApprovalBanner.tsx",
  "src/features/chat/components/SiteSecretCard.tsx",
  "src/features/chat/automation/AutomationApprovalCard.tsx"
];
const DOCK_CARDS = [
  ...new Set([...DOCK_FEET, ...DOCK_HEADS, "src/components/ui/ApprovalMail.tsx"])
];

/** @type {import("../lint.contracts.mjs").SourceContract[]} */
export default [
  {
    files: SOURCE,
    ignores: [
      ...TESTS,
      "src/components/ui/CodeWell.tsx",
      "src/components/ui/CodeBlock.tsx",
      "src/features/chat/terminal/AgentTerminalPanel.tsx",
      "src/features/processes/components/ProcessesModal.tsx",
      "src/features/settings/components/mcp/McpClientSetup.tsx",
      "src/features/chat/answer-ui/AnswerBlock.tsx",
      "src/components/ui/ErrorBoundary.tsx"
    ],
    forbid: "JSXOpeningElement[name.name='pre']",
    message:
      "A payload, a preview or a diff body is CodeWell (components/ui/CodeWell.tsx), not a <pre> with its own well. A terminal or a crash dump goes on the ignore list above with its reason."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/ui/ImageViewer.tsx"],
    forbid:
      "JSXAttribute[name.name='size'][value.value='fit'], JSXElement[openingElement.name.name=/^(Dialog|ExpandSheet|SystemSheet|PageModal)$/] JSXOpeningElement[name.name='img']:not(:has(JSXAttribute[name.name=/^(width|height)$/]), :has(JSXAttribute[name.name='className'][value.value=/(^|[ -])(size|h|w)-/]))",
    message:
      "An image opens large in ImageViewer (components/ui/ImageViewer.tsx): the one frame that hugs the picture, with its buttons outside the corner. Do not draw a picture inside a dialog or sheet; a small glyph or avatar says its size (width, height or a size class)."
  },
  {
    files: SOURCE,
    ignores: [
      ...TESTS,
      "src/components/layout/DiffLayout.tsx",
      "src/components/domain/TaskApproval.tsx",
      "src/components/domain/preview/{AgentLinkPeek,PreviewCard}.tsx",
      "src/features/chat/components/{ApprovalBanner,CapabilityCard,SiteSecretCard}.tsx",
      "src/features/chat/automation/AutomationApprovalCard.tsx",
      "src/components/domain/inbox/InboxPeek.tsx",
      "src/features/automations/components/{AutomationDetail,AutomationDetailParts,AutomationsHome}.tsx"
    ],
    forbid: "JSXOpeningElement[name.name='header']",
    message:
      "A page, bar, panel or sheet head is SurfaceHead (components/layout/Layout.tsx): back, title or navigation, meta, status, actions and close, sized by SurfaceKind. A card's or section's own heading goes on the ignore list above with its reason."
  },
  {
    files: SOURCE,
    ignores: [
      ...TESTS,
      "src/features/chat/answer-ui/controlParts.tsx",
      "src/components/domain/ModelPickers.tsx",
      "src/features/automations/components/AutomationRunSetup.tsx",
      "src/app/HandNote.tsx",
      "src/app/{ActivePlace,AppSidebar}.tsx",
      "src/features/memory/components/NotebookRail.tsx",
      "src/features/automations/components/AutomationsPlaceHead.tsx"
    ],
    forbid:
      "JSXOpeningElement[name.name='div'] > JSXAttribute[name.name='className'][value.value=/(^|\\s)[a-z0-9-]+__head(er)?(\\s|$)/]",
    message:
      "A div that is a head of a page, bar, panel or sheet is SurfaceHead (components/layout/Layout.tsx), not a `__head` class. A card's or a rail place's own head goes on the ignore list above with its reason."
  },
  {
    files: SOURCE,
    ignores: [...TESTS],
    forbid:
      "JSXAttribute[name.name='className'] :matches(Literal[value=/hover:bg-fill/][value=/(^|[\\s\"'`])w-full([\\s\"'`]|$)/], TemplateElement[value.raw=/hover:bg-fill/][value.raw=/(^|\\s)w-full(\\s|$)/])",
    message:
      "A full-width row with its own hover fill is a second row chassis: use ListRow (components/ui/ListRow.tsx) for the row, or put LIST_ROW on the host that draws its own element. Its hover, selected, focus and density are the chassis' states (tooling/css-rows.mjs holds the CSS side)."
  },
  {
    files: SOURCE,
    ignores: [
      ...TESTS,
      "src/lib/navigation/fileLocation.ts",
      "src/components/domain/modelPickerOptions.ts",
      "src/lib/models/modelNames.ts",
      "src/features/memory/**",
      "src/features/chat/lib/composerHelpers.ts",
      "src/domain/chat/workflowResult.ts"
    ],
    forbid:
      "CallExpression[callee.property.name='lastIndexOf'][arguments.0.value='/'], CallExpression[callee.property.name='split'][arguments.0.regex.pattern='[\\\\\\\\/]']",
    message:
      "Ask lib/navigation/fileLocation.ts (fileName, splitFilePath, filePlace) for a path's name and folders: one rule for both separators and a trailing one."
  },
  {
    files: SOURCE,
    ignores: [...TESTS],
    forbid:
      "JSXOpeningElement[name.name=/^(div|nav|section|footer|header|span)$/] > JSXAttribute[name.name='className'][value.value=/(^|\\s)[a-z0-9-]*(toolbar|__tools)(\\s|$)/]",
    message:
      "A row of controls is Toolbar (components/ui/Toolbar.tsx): role=toolbar, a name, its gap from the space ladder, arrows between buttons. Use closed browser/terminal chrome roles for those headers; ordinary parents own their available room. Do not draw a div with its own flex and gap."
  },
  {
    files: SOURCE,
    ignores: [...TESTS],
    forbid:
      "JSXOpeningElement[name.name='AnchoredPopover']:has(JSXAttribute[name.name='role'][value.value='dialog']):not(:has(JSXAttribute[name.name='size']))",
    message:
      "A popover that is a card (role=dialog) takes one of three widths: AnchoredPopover size sm, md or lg (padding tight or none when its rows draw their own edge). A menu has no size."
  },
  {
    files: SOURCE,
    ignores: [...TESTS],
    forbid:
      "JSXOpeningElement[name.name='AnchoredPopover']:has(JSXAttribute[name.name='size']) > JSXAttribute[name.name='className'][value.value=/(^|\\s)(w|min-w|max-w|p|px|py)-/]",
    message:
      "A card's width and padding are AnchoredPopover's size and padding props, not utility classes."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/ui/ConfirmDialog.tsx"],
    forbid: "JSXAttribute[name.name='role'][value.value='alertdialog']",
    message:
      "A confirmation that interrupts a flow (closing, leaving, a shortcut) is ConfirmDialog (components/ui/ConfirmDialog.tsx) or confirmWithOwner (lib/desktop/ask.ts); one that belongs to its own button is ConfirmAction. Do not draw a third kind."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/ui/ConfirmAction.tsx"],
    forbid:
      "JSXElement[openingElement.name.name='AnchoredPopover'] JSXElement[openingElement.name.name='Button'] > JSXText[value=/^\\s*Cancel\\s*$/]",
    message:
      "A popover that asks a yes/no question is ConfirmAction (components/ui/ConfirmAction.tsx, `choices` for more than one answer), not an AnchoredPopover with its own Cancel row."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid:
      "Literal[value=/(^|[\\s:!])animate-spin(\\s|$)/], TemplateElement[value.raw=/(^|[\\s:!])animate-spin(\\s|$)/]",
    message:
      "A spinner is <Spinner> (components/ui/Spinner.tsx), or an icon's spin prop for a glyph that turns: both run .icon-spin, which stops under reduce-motion. Never Tailwind animate-spin."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid: "ImportDeclaration[source.value=/core-free-icons\\/Tick(0[0-9]|Double0[0-9])Icon$/]",
    message:
      "A tick is the one `Check` icon (components/tick.ts, its shape in design/tick.svg); a box that draws one in CSS masks it with --tick-mask."
  },
  {
    files: SOURCE,
    ignores: [
      ...TESTS,
      "src/components/ui/RawDiffRenderer.tsx",
      "src/features/chat/components/WorkflowResultView.tsx"
    ],
    forbid:
      "Literal[value=/(^|\\s)([\\w-]+:)*(divide-y|first:border-t-0|last:border-b-0)(\\s|$)/], TemplateElement[value.raw=/(^|\\s)([\\w-]+:)*(divide-y|first:border-t-0|last:border-b-0)(\\s|$)/]",
    message:
      "A hairline between rows is the row divider: put the rows in a list of rows (ROW_LIST_HAIRLINES, components/ui/ListRow.tsx), which keeps each row's fill one gap off the line, instead of Tailwind divide-y or per-row borders."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/ui/CardParts.tsx"],
    forbid: `Literal[value=${CARD_PART_CLASSES}], TemplateElement[value.raw=${CARD_PART_CLASSES}]`,
    message:
      "A card's meta line is CardHead and its action row is CardFoot (components/ui/CardParts.tsx); never draw their classes, or a retired head or foot of a dock card, by hand."
  },
  {
    files: DOCK_CARDS,
    forbid: "JSXOpeningElement[name.name=/^(header|footer)$/]",
    message:
      "A page of the card above the composer draws its head with CardHead and its actions with CardFoot (components/ui/CardParts.tsx), not a <header> or <footer> of its own."
  },
  {
    files: DOCK_CARDS,
    forbid:
      "JSXElement[openingElement.name.name='CardFoot'] Literal[value=/(^|\\s)(ml|mr)-auto(\\s|$)/]",
    message:
      "CardFoot's `end` puts the commit buttons on the right edge and keeps them there when the row wraps; no spacer of your own."
  },
  {
    files: SOURCE,
    ignores: [...TESTS],
    forbid: "JSXAttribute[name.name='className'] Literal[value=/(^|\\s)settled-fold(\\s|$)/]",
    message:
      "A finished owner action (sent, denied, saved as a draft, created, connected) is its card folded in place: one DoneActionCards (components/domain/DoneActionCards.tsx), a settled card of one line, its words written once by doneActionOf (domain/approval/doneAction.ts). Never a second line, paragraph or row for the same thing."
  },
  {
    files: SOURCE,
    ignores: [...TESTS],
    forbid:
      "Identifier[name=/^(mailSettledLine|SettledLine|AutomationCreateRow)$/], JSXIdentifier[name=/^(SettledLine|AutomationCreateRow)$/]",
    message:
      "These are the retired recipes for a finished owner action. It is a settled card, DoneActionCards, its words written by doneActionOf (domain/approval/doneAction.ts)."
  },
  {
    files: ["src/features/chat/components/WorkResults.tsx"],
    forbid: "JSXOpeningElement[name.name='p']",
    message:
      "A finished owner action is a DoneActionCards card, never a paragraph written in WorkResults."
  },
  {
    files: ["src/features/chat/components/*.tsx", "src/components/domain/DoneActionCards.tsx"],
    ignores: [...TESTS],
    forbid: "TemplateElement[value.raw=/\\]\\(/], Literal[value=/\\]\\(/]",
    message:
      "The link in a finished owner action's words is written once, in domain/approval/doneAction.ts (link, connectionDoneAction, chatDoorDoneAction); a card component draws a DoneAction and builds no link markup."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/ui/CardParts.tsx"],
    forbid:
      "JSXAttribute[name.name='data-card-actions'], Literal[value=/(^|\\s)(card-content__body|approval-frame__body|approval-part|approval-card--bounded|approval-card__head|approval-document__head|approval-document__sections|approval-document__section|approval-edit__name-field)(\\s|$)/]",
    message:
      "CardContent owns the faded payload and fixed CardActions slot. Use the closed role and approval/document parents, never a second body/footer recipe."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid:
      "JSXOpeningElement[name.name=/^(CardContent|CardActions|ApprovalFrame|ApprovalHeading|ApprovalFacts|ApprovalSections|ApprovalDecisionRow)$/] > JSXAttribute[name.name=/^(className|style|[A-Za-z]*ClassName)$/], JSXOpeningElement[name.name=/^(CardContent|CardActions|ApprovalFrame|ApprovalHeading|ApprovalFacts|ApprovalSections)$/] > JSXSpreadAttribute",
    message:
      "Card and approval parents expose semantic slots, not caller geometry or spread escapes. Native permission hosts keep their own surrounding track."
  },
  {
    files: [
      "src/components/ui/AskShell.tsx",
      "src/components/domain/ProposalRow.tsx",
      "src/components/domain/ApprovalDecisionRow.tsx",
      "src/features/chat/components/CapabilityCard.tsx"
    ],
    require: "JSXIdentifier[name='CardContent']",
    message:
      "Asks, proposals, decisions and open security lists compose the shared payload/actions boundary beneath their existing heads."
  },
  ...DOCK_FEET.map((file) => ({
    files: [file],
    require: "JSXIdentifier[name=/^(CardFoot|ApprovalDecisionRow)$/]",
    message:
      "This page draws its actions with CardFoot, directly or through ApprovalDecisionRow, which owns permission buttons."
  })),
  ...DOCK_HEADS.map((file) => ({
    files: [file],
    require: "JSXIdentifier[name=/^(CardHead|ApprovalHeading)$/]",
    message:
      "This page of the card above the composer draws its head with CardHead (components/ui/CardParts.tsx), the one head of every dock card."
  })),
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/layout/Layout.tsx"],
    forbid:
      "JSXAttribute[name.name='trailing'] > JSXExpressionContainer > JSXElement > JSXOpeningElement > JSXIdentifier[name='ChevronRight']",
    message:
      "A row that only opens something else is a door: put it in Links (components/layout/Layout.tsx), which draws a compact wrapping group of labelled destination buttons with counts and chevrons. Never a section and a card around one door (layout-foundation.md, Lone rows)."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/components/ui/ChoiceCheck.tsx"],
    forbid:
      "JSXElement:has(JSXAttribute[name.name='aria-selected']) JSXOpeningElement[name.name='Check'], JSXElement:has(JSXAttribute[name.name='aria-checked']) JSXOpeningElement[name.name='Check'], JSXElement[openingElement.name.property.name='ItemIndicator'] JSXOpeningElement[name.name='Check']",
    message:
      "The chosen item of a choice wears ChoiceCheck (components/ui/ChoiceCheck.tsx), the one check: a menu row takes `checked` on MenuItem, an option renders <ChoiceCheck />. Never a check of its own size or colour."
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/lib/dom/overlayStack.ts", "src/hooks/useCommandHold.ts"],
    forbid:
      "CallExpression[callee.property.name='addEventListener'][callee.object.name=/^(window|document)$/][arguments.0.value=/^(pointerdown|mousedown)$/]",
    message:
      "A press outside a layer closes it through overlayStack alone (useDismissOnOutsidePress, lib/dom/overlayStack.ts), which keeps the layers opened from it. Never a window or document press listener of its own."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid:
      "Program:has(CallExpression[callee.name='useOverlayLayer']):not(:has(JSXIdentifier[name='OverlayLayerScope']))",
    message:
      "A layer wraps what it draws in OverlayLayerScope (lib/dom/overlayStack.ts), with the handle useOverlayLayer returns: every layer opened inside it (a menu, a dialog, an expanded table, a nested peek) then belongs to it, however it was opened."
  },
  {
    files: SOURCE,
    ignores: [
      ...TESTS,
      "src/components/ui/Dialog.tsx",
      "src/components/ui/AnchoredPopover.tsx",
      "src/components/ui/Palette.tsx",
      "src/features/feedback/FeedbackPanel.tsx",
      "src/components/workspace/ReadingPeek.tsx",
      "src/components/ui/Toaster.tsx",
      "src/components/ui/Tooltip.tsx",
      "src/components/ui/ModalScrim.tsx",
      "src/features/chat/components/MessageActions.tsx",
      "src/features/chat/components/SelectionReplyPill.tsx",
      "src/components/workspace/SidebarPlaceSlot.tsx",
      "src/features/inspect/components/Inspect.tsx",
      "src/features/inspect/components/DeveloperPanel.tsx",
      "src/features/feedback/ScreenshotEditor.tsx"
    ],
    forbid: "CallExpression[callee.name='createPortal']",
    message:
      "A surface portaled over the page is a layer: draw it with Dialog, AnchoredPopover or PeekSurface, which register it with overlayStack and record what it was opened from. A new footprint (no Escape, no outside press) goes on this list with its reason."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid:
      "Program:has(JSXIdentifier[name='PeekSurface']) JSXOpeningElement[name.name='PanelHeader']",
    message:
      "A peek's head is SurfaceHead (components/layout/Layout.tsx): its close on the fill line, its title on the text line, the same in every peek. Never a bare PanelHeader in a peek."
  },
  {
    files: SOURCE,
    ignores: [
      ...TESTS,
      "src/components/layout/Layout.tsx",
      "src/components/ui/Disclosure.tsx",
      "src/components/ui/MenuItem.tsx",
      "src/features/chat/components/DockPager.tsx",
      "src/components/ui/ImageViewer.tsx",
      "src/components/ui/MarkdownTable.tsx",
      "src/features/command-palette/components/Row.tsx",
      "src/features/command-palette/components/Breadcrumbs.tsx",
      "src/features/memory/components/MemoryInstruments.tsx",
      "src/features/automations/components/AutomationRail.tsx",
      "src/features/memory/components/NotebookRail.tsx",
      "src/features/processes/components/ProcessesModal.tsx",
      "src/features/chat/components/CapabilityCard.tsx",
      "src/features/settings/components/mcp/connectionStatus.tsx"
    ],
    forbid:
      "JSXElement[openingElement.name.name=/^(button|Button)$/] JSXOpeningElement[name.name='ChevronRight'], JSXAttribute[name.name='trailingIcon'] > JSXExpressionContainer > Identifier[name='ChevronRight']",
    message:
      "A control that opens something else and wears a chevron is a door: put it in Links (components/layout/Layout.tsx), a compact wrapping group of labelled destination buttons, without a section or card. A pager, a sort caret or a submenu mark goes on the ignore list above with its reason."
  },
  {
    files: SOURCE,
    ignores: [
      ...TESTS,
      "src/components/ui/PanelRows.tsx",
      "src/components/ui/useFold.ts",
      "src/components/ui/ClampedText.tsx",
      "src/features/automations/components/AutomationInstructions.tsx",
      "src/features/chat/terminal/AgentTerminalPanel.tsx",
      "src/features/automations/components/AutomationDetail.tsx"
    ],
    forbid:
      "TemplateLiteral:has(> TemplateElement[value.raw=/^Show (all )?$/]):has(> TemplateElement[value.raw=/^ more/]), TemplateElement[value.raw=/^Show all/], Literal[value=/^Show (all|\\d+ more|more)/], JSXText[value=/^\\s*Show (all|more)/]",
    message:
      'A long list folds through PanelRows (useFold and its one MoreRow, "Show N more", components/ui/PanelRows.tsx): one cap, one wording, never a fold or a Show all of its own.'
  },
  {
    files: SOURCE,
    ignores: [...TESTS, "src/stores/mcp-connections.ts"],
    forbid: "Literal[value=/^(Connected|Ready)$/], JSXText[value=/^\\s*(Connected|Ready)\\s*$/]",
    message:
      "A thing that works says no status word: statusWord (domain/status/statusWord.ts) names only the states that ask for attention or are on their way, and returns null for a working one."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid:
      "Literal[value=/(^|\\s)(settings-(setting-row|sub-row|sub-hint|drow|thead|archive-actions|event-automations|recipe--off)|model-(pair|reindex(-bar)?)|task-peek__(agents-title|file(-row|-name)?))(\\s|$)/], TemplateElement[value.raw=/(^|\\s)(settings-(setting-row|sub-row|sub-hint|drow|thead)|task-peek__agents-title)(\\s|$)/]",
    message:
      "SettingsRows and PanelRows own these retired row, hint, head, action and file slots; do not borrow feature classes or rebuild their geometry."
  },
  {
    files: ["src/features/settings/**/*.tsx"],
    forbid:
      "JSXOpeningElement[name.name='Card']:has(> JSXAttribute[name.name='kind'][value.value='rows'])",
    message:
      "Settings row cards use SettingsRows, whose parent owns their density and aligned tracks, including mixed CardBlock content."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid:
      "Literal[value=/(^|\\s)task-peek__copy(\\s|$)/], TemplateElement[value.raw=/(^|\\s)task-peek__copy(\\s|$)/]",
    message:
      "A dated metadata action uses Button textRole metadata; its intrinsic type and padding have one shared owner, never a feature Copy recipe."
  },
  {
    files: SOURCE,
    ignores: TESTS,
    forbid:
      "ObjectExpression:has(> Property[key.name='kind'][value.value='icon']):has(> Property[key.name='node'] JSXOpeningElement[name.name='ChoiceCheck'])",
    message:
      "ChoiceCheck is a chosen value, never an icon button: a LineEnd uses kind value; menu and select choice lanes keep their own shared owner."
  },
  {
    files: SOURCE,
    ignores: [
      ...TESTS,
      "src/components/ui/ValueTrigger.tsx",
      "src/components/ui/Select.tsx",
      "src/components/ui/SplitAction.tsx",
      "src/app/QuickCapture.tsx",
      "src/components/domain/SpacePill.tsx",
      "src/features/chat/automation/AutomationApprovalCard.tsx"
    ],
    forbid: [
      "JSXAttribute[name.name='trailingIcon'] > JSXExpressionContainer > Identifier[name='ChevronDown']",
      "JSXElement:has(JSXAttribute[name.name='aria-haspopup']) > JSXElement > JSXOpeningElement[name.name='ChevronDown']"
    ].join(", "),
    message:
      "A value chosen from a menu at a row's end opens from ValueTrigger (components/ui/ValueTrigger.tsx): the value in the one raised trigger with its chevron, in the row's end track as kind value."
  }
];
