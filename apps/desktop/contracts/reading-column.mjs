const READING_COLUMN_SURFACES = [
  ["src/features/chat/components/Messages.tsx", "board-chat__lane"],
  ["src/components/layout/ComposerLayout.tsx", "board-composer-wrap"],
  ["src/features/chat/components/ApprovalBanner.tsx", "board-approval-stack__lane"],
  ["src/components/layout/Layout.tsx", "surface-page"],
  ["src/components/layout/ReadingDocument.tsx", "layout-reading-page"],
  ["src/components/layout/EmptyMessage.tsx", "empty-message-host"]
];

/** @type {import("../lint.contracts.mjs").SourceContract[]} */
export default [
  {
    files: ["src/features/chat/components/Composer.tsx"],
    require: "JSXOpeningElement[name.name='ComposerWrap']",
    message: "Composer uses ComposerWrap for its shared reading column."
  },
  {
    files: ["src/features/settings/components/SettingsPage.tsx"],
    require:
      "JSXOpeningElement[name.name='SurfacePage']:has(JSXAttribute[name.name='kind'][value.value='reading'])",
    message: "SettingsPage uses the reading SurfacePage for its shared reading column."
  },
  {
    files: ["src/features/automations/components/AutomationsModal.tsx"],
    require:
      "JSXOpeningElement[name.name='EmptyMessage']:has(JSXAttribute[name.name='kind'][value.value='automation'])",
    message: "The empty Automations page uses the reading-column EmptyMessage."
  },
  {
    files: ["src/features/memory/components/MemoryMain.tsx"],
    require:
      "JSXOpeningElement[name.name='EmptyMessage']:has(JSXAttribute[name.name='kind'][value.value='memory'])",
    message: "The empty Memory page uses the reading-column EmptyMessage."
  },
  ...[
    ["MemoryNote", "read"],
    ["MemoryEditor", "source"]
  ].map(([component, kind]) => ({
    files: [`src/features/memory/components/${component}.tsx`],
    require: `JSXOpeningElement[name.name='ReadingPage']:has(JSXAttribute[name.name='kind'][value.value='${kind}'])`,
    message: `${component} uses ReadingPage's ${kind} layout for its reading column.`
  })),
  ...READING_COLUMN_SURFACES.map(([file, marker]) => ({
    files: [file],
    require: `JSXAttribute[name.name='className'] Literal[value=/(^| )${marker}( |$)/][value=/(^| )reading-column( |$)/]`,
    message: `The ${marker} element sits on the shared .reading-column primitive.`
  }))
];
