/** @type {import("../lint.contracts.mjs").SourceContract[]} */
export default [
  {
    files: ["src/components/ui/Input.tsx", "src/components/ui/Textarea.tsx"],
    require: "JSXIdentifier[name='FieldGroup']",
    message:
      "Input and Textarea compose the shared FieldGroup; retain their distinct native interiors."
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
    files: ["src/features/memory/components/MemoryInspector.tsx"],
    forbid: "JSXOpeningElement[name.name='button']",
    message:
      "Memory reference and edit-history actions use ReferenceRow and HistoryRow; their parent owns item spacing."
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
    files: ["src/features/automations/components/AutomationDetail.tsx"],
    require: "JSXIdentifier[name='SurfaceBody']",
    message:
      "An ordinary detail page uses SurfaceBody under SurfaceHead; its parent owns content spacing and the scroll edge."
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
    files: ["src/components/layout/FactSpan.tsx"],
    forbid: "RestElement, JSXSpreadAttribute, TSPropertySignature[key.name=/^(className|style)$/]",
    message:
      "FactSpan owns its layout through closed block/columns modes and the shared Reveal, without per-site overrides."
  },
  {
    files: ["src/components/ui/FactList.tsx"],
    forbid:
      "FunctionDeclaration[id.name=/^(FactList|FactField|FactValue)$/] :matches(RestElement, JSXSpreadAttribute, TSPropertySignature[key.name=/^(className|style)$/], TSTypeReference[typeName.name='HTMLAttributes'])",
    message:
      "Keep FactList, FactField and FactValue closed; Fact, FactChip and FactChips separately retain their DOM and interaction attributes."
  },
  {
    files: ["src/components/ui/Properties.tsx"],
    forbid:
      "JSXOpeningElement[name.name=/^(Card|Chip)$/], JSXAttribute[name.name='className'][value.value=/doc-prop-(editable|edit-input|value|content)/], JSXOpeningElement[name.name='Section'] > JSXAttribute[name.name='label'][value.value='Page details'], JSXOpeningElement[name.name='Fact'] > JSXAttribute[name.name='lead'], JSXOpeningElement[name.name='SourceReferences'] > JSXAttribute[name.name=/^(presentation|className|style)$/]",
    message:
      "Properties uses one document Section and FactList: row/field/pill owners supply hover, editing and actions. Do not restore boxed Page details, type icons, per-value field paint or plus chips."
  }
];
