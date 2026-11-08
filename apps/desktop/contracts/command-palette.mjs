/** @type {import("../lint.contracts.mjs").SourceContract[]} */
export default [
  {
    files: ["src/components/domain/ModelPickers.tsx"],
    forbid: "Literal[value=/menu-row|model-picker__model-option/]",
    message: "Model options render the shared ListRow; do not restore bare menu-row options."
  },
  {
    files: ["src/features/command-palette/components/CommandPalette.tsx"],
    forbid: "Identifier[name='SPRING_POPOVER'], JSXAttribute[name.name='layout']",
    message:
      "The palette opens as the shared sheet: no popover spring and no layout animation of its own."
  },
  {
    files: ["src/features/command-palette/components/PaletteBody.tsx"],
    forbid:
      "Identifier[name='AnimatePresence'], JSXAttribute[name.name=/^layout(Id)?$/], JSXIdentifier[name='Search']",
    message:
      "The palette swaps views in place: no AnimatePresence, no layout animation, no search glyph."
  }
];
