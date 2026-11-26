/** @type {import("../lint.contracts.mjs").SourceContract[]} */
export default [
  {
    files: ["src/features/memory/components/MemoryDocumentTabs.tsx"],
    require:
      "ObjectExpression:has(Literal[value='--space-1']):has(Literal[value='--tab-overflow-min-width']):has(Literal[value='--instrument-layout-gap'])",
    message:
      "The open-page strip sizes itself from the shared tab tokens (--space-1, --tab-overflow-min-width, --instrument-layout-gap)."
  },
  {
    files: ["src/features/memory/components/NotebookRail.tsx"],
    require:
      "JSXOpeningElement[name.name='BlurSwap']:has(JSXAttribute[name.name='variant'][value.value='block'])",
    message: 'The Memory list swaps as one block from a blur: <BlurSwap variant="block">.'
  },
  {
    files: ["src/features/memory/components/NotebookRail.tsx"],
    forbid:
      "Identifier[name=/^(AnimatePresence|CONTENT_SWAP_VARIANTS|TabPanels)$/], JSXIdentifier[name=/^(AnimatePresence|TabPanels)$/]",
    message:
      "The Memory list swap is the shared block blur: no hand-rolled presence, content-slide variants or sliding panels."
  },
  {
    files: ["src/features/memory/components/NotebookRail.tsx"],
    forbid: "CallExpression[callee.name='stem']",
    message: "Files rows name pages by title (filesLabel), never by filename stem."
  },
  {
    files: [
      "src/features/memory/components/ArtifactMemoryView.tsx",
      "src/features/memory/components/MemoryMain.tsx",
      "src/features/memory/components/MemoryInspectorPlane.tsx"
    ],
    forbid:
      "Identifier[name=/^(CONTENT_SWAP_VARIANTS|RISE_IN|PanelLeftClose|PanelLeftOpen)$/], JSXIdentifier[name=/^(PanelLeftClose|PanelLeftOpen)$/]",
    message:
      "Memory's page swaps are the route fade and its rail toggle the shared SidebarToggle: no content-slide variants, rise-in or private panel glyphs."
  },
  {
    files: ["src/features/memory/components/MemoryInspector.tsx"],
    require:
      "JSXOpeningElement[name.name='TabPanels']:has(JSXAttribute[name.name='direction'] Identifier[name='paneDirection'])",
    message: "The inspector's panes swap in a TabPanels on useTabDirection's direction."
  },
  {
    files: [
      "src/features/memory/components/ArtifactMemoryView.tsx",
      "src/features/memory/components/MemoryInspector.tsx"
    ],
    forbid: "Literal[value='records'], Identifier[name=/^(RecordDetailPane|setRecordPinned)$/]",
    message: "Memory has no records pane or pinned record detail: the peek holds links and history."
  },
  {
    files: ["src/features/memory/components/MemoryMain.tsx"],
    require: "Identifier[name='ROUTE_FADE_TRANSITION']",
    message: "A note change moves on the route cross-fade (ROUTE_FADE_TRANSITION)."
  },
  {
    files: ["src/features/memory/components/MemoryInspectorPlane.tsx"],
    require:
      "JSXOpeningElement[name.name='WorkspaceResizeHandle'] > JSXAttribute[name.name='cssVar'][value.value='--mw-ctx-w']",
    message: "The memory context peek drags its own width (--mw-ctx-w)."
  },
  {
    files: [
      "src/features/memory/components/ArtifactMemoryView.tsx",
      "src/features/memory/components/MemoryMain.tsx",
      "src/features/memory/components/MemoryInspectorPlane.tsx"
    ],
    forbid:
      "Literal[value=/memory\\.railWidth|ctx-hidden/], Literal[value=516], Literal[value=720]",
    message:
      "No memory-local rail width, hidden-context class or pixel widths: the rail is the app sidebar, the peek takes --mw-ctx-w."
  },
  {
    files: ["src/features/memory/hooks/useInstrumentsFit.ts"],
    require:
      "CallExpression[callee.property.name='setProperty'][arguments.0.value='--memory-instrument-expanded-width']",
    message: "The instruments' measured width is written to --memory-instrument-expanded-width."
  },
  {
    files: ["src/features/memory/hooks/useInstrumentsFit.ts"],
    require: "CallExpression[callee.name='useResizeObserver']",
    message: "The instruments re-measure their fit on a ResizeObserver."
  },
  {
    files: ["src/features/memory/hooks/useInstrumentsFit.ts"],
    require:
      "CallExpression[callee.property.name='getPropertyValue'][arguments.0.value='--instrument-expanded-room']",
    message: "Whether the instruments fit is read against --instrument-expanded-room."
  },
  {
    files: ["src/features/memory/components/MemoryInstruments.tsx"],
    require: "JSXAttribute[name.name='iconA'] JSXIdentifier[name='ChevronRight']",
    message: "The instrument collapse control swaps to a ChevronRight."
  },
  {
    files: ["src/features/memory/components/MemoryInstruments.tsx"],
    require: "JSXOpeningElement[name.name='MoreHorizontal']",
    message: "The page actions open from the MoreHorizontal instrument."
  },
  {
    files: ["src/features/memory/components/ArtifactMemoryView.tsx"],
    require:
      "JSXOpeningElement[name.name='MemoryEditReview']:has(JSXAttribute[name.name='closing'] Identifier[name='reviewClosing']):has(JSXAttribute[name.name='onExitComplete'] Identifier[name='finishReviewExit'])",
    message:
      "The edit review stays mounted while closing and releases the room on its exit (closing={reviewClosing}, onExitComplete={finishReviewExit})."
  },
  {
    files: ["src/features/memory/components/ArtifactMemoryView.tsx"],
    require:
      "JSXAttribute[name.name='onOpenChange'] CallExpression[callee.name='setDiffClosing'] > UnaryExpression[operator='!'][argument.name='open']",
    message:
      "The diff sheet marks the room closing when it starts to leave (onOpenChange → setDiffClosing(!open))."
  },
  {
    files: ["src/features/memory/hooks/useMemoryEditing.ts"],
    require: "VariableDeclarator[id.name='requestReviewExit']",
    message: "Leaving the review goes through requestReviewExit, which waits for the sheet's exit."
  },
  {
    files: ["src/features/memory/components/MemorySurface.tsx"],
    forbid:
      "JSXAttribute[name.name=/^(role|aria-modal)$/], Identifier[name=/^(useFocusTrap|useOverlayLayer|ShellBackButton|goToNewSessionHome)$/], JSXIdentifier[name='ShellBackButton']",
    message:
      "Memory is a route: no dialog role, focus trap, overlay layer, own back button or Home eviction."
  },
  {
    files: ["src/features/memory/components/MemoryDocumentTabs.tsx"],
    require: "JSXIdentifier[name='DocumentTabs']",
    message: "The open-page strip is the shared DocumentTabs."
  },
  {
    files: ["src/features/memory/components/MemoryDocumentTabs.tsx"],
    require: "CallExpression[callee.name='documentTabShells']",
    forbid: "MemberExpression[property.name='parentElement']",
    message:
      "Measure complete DocumentTabs shells for natural width and hidden counts, never a label button's incidental parent."
  },
  {
    files: ["src/features/memory/components/MemoryNote.tsx"],
    forbid: "Identifier[name='CONTENT_SWAP_VARIANTS']",
    message: "A note swap is the route cross-fade, never the content-slide variants."
  },
  {
    files: ["src/features/memory/components/MemoryDiffOverlay.tsx"],
    forbid:
      "JSXMemberExpression[object.name='motion'], Identifier[name='capturePage'], Literal[value=/mw-dv-backdrop/]",
    message:
      "The diff sheet moves through surfaceMotion over the live room: no motion component, no captured backdrop."
  },
  {
    files: ["src/features/memory/components/MemoryDiffOverlay.tsx"],
    forbid: "JSXText[value=/\\b(Split|Unified)\\b/], Literal[value=/^(Split|Unified)$/]",
    message: "The page-edit diff has one reading; no Split/Unified switch."
  },
  {
    files: [
      "src/features/memory/components/MemoryEditReview.tsx",
      "src/features/memory/components/WikiRenameDialog.tsx",
      "src/features/memory/components/MemoryDiffOverlay.tsx"
    ],
    require: "JSXOpeningElement[name.name='Dialog']",
    message: "A memory review sheet is a Dialog (components/ui/Dialog.tsx), on the shared scrim."
  },
  {
    files: ["src/features/memory/components/MemoryEditReview.tsx"],
    forbid:
      "JSXOpeningElement[name.object.name='motion'] > JSXAttribute[name.name=/^(initial|animate|exit|transition|variants)$/]",
    message: "Review sheets share scrimMotionProps / sheetMotionProps; no inline motion props."
  }
];
