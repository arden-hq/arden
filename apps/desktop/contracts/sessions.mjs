/** @type {import("../lint.contracts.mjs").SourceContract[]} */
export default [
  {
    files: ["src/features/sessions/components/SpacesPlace.tsx"],
    require: "CallExpression[callee.name='spaceMenuEntries']",
    message:
      "The sidebar's Space menu is spaceMenuEntries(…), the one builder for a Space's entries."
  },
  {
    files: ["src/features/sessions/components/SpacesPlace.tsx"],
    forbid:
      "Property[key.name='label'][value.value='Set aside'], CallExpression[callee.name='archiveSpace']",
    message:
      "The sidebar writes no Space menu rows of its own (no Set aside, no archiveSpace): spaceMenuEntries owns them."
  },
  {
    files: [
      "src/features/sessions/components/SpacesPlace.tsx",
      "src/features/spaces/components/SpacePeek.tsx",
      "src/features/command-palette/components/PaletteBody.tsx"
    ],
    forbid: [
      "BinaryExpression[operator=/^[!=]==?$/][right.value='ready'][left.property.name=/[Mm]utable/]",
      "BinaryExpression[operator=/^[!=]==?$/][right.value='ready'][left.name=/[Mm]utable/]"
    ].join(", "),
    message:
      "Whether a Space can be changed is selectSpaceWritable's answer; do not derive a second one."
  },
  {
    files: [
      "src/features/sessions/components/SpacesPlace.tsx",
      "src/features/spaces/components/SpacePeek.tsx",
      "src/features/command-palette/components/PaletteBody.tsx"
    ],
    require: "CallExpression[callee.name='selectSpaceWritable']",
    message: "This surface reads whether its Space can be changed from selectSpaceWritable."
  },
  {
    files: ["src/features/sessions/components/SpacesPlace.tsx"],
    forbid: "JSXIdentifier[name='RowAction']",
    message: "Chats is a section like Spaces: no per-group row actions."
  },
  {
    files: ["src/features/sessions/components/SpacesPlace.tsx"],
    forbid: "JSXOpeningElement[name.name='button']",
    message:
      "A row in the sidebar is RailRow (it sits on the rail's lines); do not draw a <button> row by hand."
  }
];
