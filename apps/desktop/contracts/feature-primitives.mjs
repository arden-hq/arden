const FEATURE = ["src/features/**/*.tsx", "src/app/**/*.tsx"];
const NOT_TESTS = ["src/**/*.test.tsx"];

const WIDGET_ROLES =
  "menu|menubar|menuitem|menuitemradio|menuitemcheckbox|listbox|option|dialog|tab|tablist|tabpanel|combobox|switch|checkbox|radio|radiogroup|slider|spinbutton|tooltip|tree|treeitem|grid|gridcell|toolbar|button|link";

/** @type {import("../lint.contracts.mjs").SourceContract[]} */
export default [
  {
    files: FEATURE,
    ignores: NOT_TESTS,
    baseline: "feature-raw-controls",
    forbid:
      "JSXOpeningElement[name.name=/^(button|select|option|a|dialog|details|summary)$/], JSXOpeningElement[name.name=/^(?!button$)[a-z]/] > JSXAttribute[name.name=/^(onClick|onKeyDown)$/], JSXAttribute[name.name=/^contentEditable$/i]",
    message:
      "Feature code composes controls from components/ (catalog: src/components/README.md): <Button>, <Select>, <ExternalLink>/<ProseLink>, <Dialog>, <Collapse>. A role the catalog lacks gets its shared component first, never a local one."
  },
  {
    files: FEATURE,
    ignores: NOT_TESTS,
    baseline: "feature-widget-roles",
    forbid: `JSXAttribute[name.name='role'] Literal[value=/^(${WIDGET_ROLES})$/]`,
    message:
      "An ARIA widget role (menu, listbox, option, dialog, tab, switch, button…) is a hand-built widget: compose the shared one from components/ (catalog: src/components/README.md), or add it there first."
  },
  {
    files: FEATURE,
    ignores: NOT_TESTS,
    baseline: "feature-overlay-primitives",
    forbid:
      "ImportDeclaration[source.value=/^(@floating-ui|@base-ui|@radix-ui|@headlessui|@ariakit|react-aria|react-stately|cmdk|vaul|downshift)(\\/|$)/], ImportSpecifier[imported.name='createPortal'], MemberExpression[property.name='createPortal'], ImportDeclaration[source.value=/^@\\/(hooks\\/useReanchor|components\\/ui\\/(popoverPlacement|tooltipPlacement))$/] > ImportSpecifier[importKind!='type']",
    message:
      "Headless, floating and portal primitives (Base UI, floating-ui, cmdk, createPortal, placement helpers) belong to components/: open an <AnchoredPopover>, <ContextMenu>, <Dialog>, <Palette> or <Tooltip> (catalog: src/components/README.md)."
  }
];
