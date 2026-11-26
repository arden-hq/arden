/** @type {import("../lint.contracts.mjs").SourceContract[]} */
export default [
  {
    files: ["src/components/ui/TabPanels.tsx"],
    forbid: "Property[key.name=/^(x|y|filter|height|width)$/]",
    message: "TabPanels swaps by opacity only: no x, y, filter, height or width."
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
