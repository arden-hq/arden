const READING_COLUMN_SURFACES = [
  ["src/features/chat/components/Messages.tsx", "board-chat__lane"],
  ["src/components/layout/ComposerLayout.tsx", "board-composer-wrap"],
  ["src/features/chat/components/ApprovalBanner.tsx", "board-approval-stack__lane"],
  ["src/features/home/components/Home.tsx", "mission-control__top"],
  ["src/components/layout/Layout.tsx", "surface-page"],
  ["src/features/memory/components/MemoryNote.tsx", "mw-page"],
  ["src/features/automations/components/AutomationsModal.tsx", "automation-workspace__empty"]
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
  ...READING_COLUMN_SURFACES.map(([file, marker]) => ({
    files: [file],
    require: `JSXAttribute[name.name='className'] Literal[value=/(^| )${marker}( |$)/][value=/(^| )reading-column( |$)/]`,
    message: `The ${marker} element sits on the shared .reading-column primitive.`
  }))
];
