/** @type {import("../lint.contracts.mjs").SourceContract[]} */
export default [
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: [
      "src/lib/shell/shortcutLayer.ts",
      "src/components/ui/AnchoredPopover.tsx",
      "src/components/ui/ImageViewer.tsx",
      "src/components/workspace/SidebarCard.tsx",
      "src/features/chat/hooks/useCardChord.ts",
      "src/features/chat/hooks/useDictation.ts",
      "src/lib/dom/scrollIntent.ts",
      "src/features/inspect/components/DeveloperPanel.tsx",
      "src/features/inspect/components/Inspect.tsx",
      "src/components/domain/preview/usePreview.tsx",
      "src/features/memory/components/MemoryDiffOverlay.tsx",
      "src/features/memory/hooks/useMemoryEditing.ts",
      "src/features/onboarding/components/FirstRunParts.tsx",
      "src/features/onboarding/tour/Tour.tsx",
      "src/features/settings/components/AppearanceTab.tsx",
      "src/hooks/useCommandHold.ts",
      "src/hooks/useDragWidth.ts",
      "src/hooks/useFocusTrap.ts",
      "src/lib/dom/overlayStack.ts",
      "src/lib/motion/boardMotion.ts"
    ],
    forbid: "CallExpression[callee.property.name='addEventListener'][arguments.0.value='keydown']",
    message:
      "A key chord is a shortcut: add it to lib/shell/shortcuts.ts and handle it with useShortcut (lib/shell/shortcutLayer.ts). A listener that is one widget's own keyboard (Escape, arrows, Tab) is listed in contracts/lib.mjs with its reason."
  },
  {
    files: ["src/stores/types.ts"],
    forbid:
      "TSPropertySignature[key.name=/^\\w+Error$/]:not([typeAnnotation.typeAnnotation.type='TSFunctionType'])",
    message:
      "A server-owned list or setting is a createRemoteValue (stores/server-lists.ts): its failure is the entry's `error`, not an `xError` field beside it."
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/react/lazyComponent.ts"],
    forbid:
      "ImportDeclaration[source.value='react'] > ImportSpecifier[imported.name='lazy'], CallExpression[callee.object.name='React'][callee.property.name='lazy']",
    message:
      "Split a component with lazyComponent (@/lib/react/lazyComponent): it retries a failed chunk fetch and offers prefetch()."
  },
  {
    files: ["src/lib/motion/tokens.ts"],
    forbid:
      "VariableDeclarator[id.name=/^(SPRING_THEME_TOGGLE|POSE_MODAL|CONTENT_SWAP_VERTICAL_VARIANTS)$/]",
    message:
      "Retired one-off motion token: the theme toggle, modals and content swaps use the shared transitions."
  },
  {
    files: ["src/actions/spaces/effects.ts"],
    forbid: "Identifier[name='useState'], CallExpression[callee.name='setBusy']",
    message: "Busy state belongs to the surface that runs a Space row, not to its effect."
  },
  {
    files: ["src/domain/space/spaceActions.ts"],
    forbid:
      "JSXElement, JSXFragment, TSTypeReference[typeName.name='ReactNode'], TSQualifiedName[left.name=/^(JSX|React)$/], MemberExpression[object.name='React'], Identifier[name=/^render[A-Z]/]",
    message:
      "Nothing renderable in the Space action list: a panel travels as its id, the host draws it."
  },
  {
    files: ["src/domain/space/spaceActions.ts"],
    forbid:
      "TSPropertySignature[key.name=/^(run|onSelect|onClick|perform)$/], Property[key.name=/^(run|onSelect|onClick|perform)$/], TSPropertySignature[key.name!='when'] > TSTypeAnnotation > TSFunctionType, TSMethodSignature",
    message:
      "No row declares what to do: the doing lives in actions/spaces/effects.ts; `when` is the only function a row carries."
  },
  {
    files: ["src/features/work/**/*.{ts,tsx}", "src/domain/work/workState.ts"],
    forbid: "MemberExpression[object.name='item'][property.name='kind'], Literal[value='blocker']",
    message:
      "Work state comes from status and the Run projection, never from the retired item kind."
  }
];
