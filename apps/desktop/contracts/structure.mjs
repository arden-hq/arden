const FEATURE = ["src/features/**/*.tsx", "src/app/**/*.tsx"];
const NOT_TESTS = ["src/**/*.test.tsx"];

const STRUCTURAL =
  "Surface[A-Za-z]*|Section|SectionGroup|SettingsRows|SettingsSettingRow|SettingsSubRow|SettingsDataRow|SettingsSubHint|SettingsTableHead|PanelRows|PanelSection|Card|CardBlock|CardHead|CardFoot|Stack|Links|ListRow|PanelRow|PickerRow|RailRow|MenuItem|Row|EndSlot|Toolbar|Disclosure|Tabs|DocumentTabs|Dialog|PageModal|SystemSheet|AnchoredPopover|ContextMenu|Callout|FactList|FactSpan|FactField|FactValue|FactAction|ReadingDocument|ApprovalFacts|EmptyLine|EdgeScroll";
const CONTROLS = "Button|Input|Textarea|Select|SearchInput";
const SPACING_CLASS =
  "(^|[ ])-?(m[xytrblse]?|p[xytrblse]?|gap(-[xy])?|space-[xy])-([[]|[0-9]|px|auto)";

/** @type {import("../lint.contracts.mjs").SourceContract[]} */
export default [
  {
    files: ["src/**/*.{ts,tsx}"],
    forbid:
      "ImportDeclaration[source.value=/(^|\\/)components\\/ui\\/(PanelHeader|PanelSection|InspectorCard)$/]",
    message:
      "Retired head and section wrappers use SurfaceHead and Section from components/layout/Layout; never restore another owner."
  },
  {
    files: ["src/**/*.tsx"],
    forbid:
      "JSXOpeningElement[name.name=/^(RailPlaceHead|RailContent|RailActions|RailTree|RailTreeChildren|RailTreeRow|RailNotes|RailNoteRow|WorkspaceRail|WorkspaceRailFooter)$/] > JSXAttribute[name.name=/^(className|style|[A-Za-z]*ClassName)$/], JSXOpeningElement[name.name='RailRow'] > JSXAttribute[name.name=/^(style|labelClassName)$/]",
    message:
      "Workspace rail parents own place, content, action and tree tracks. Pass semantic density/depth and events, never structural styles or classes."
  },
  {
    files: ["src/**/*.tsx"],
    forbid:
      "JSXOpeningElement[name.name=/^(Section|SectionGroup|SettingsRows|SettingsRowActions|Card|CardBlock|Stack|Links|ChartLayout)$/] > JSXAttribute[name.name=/^(className|style|[A-Za-z]*ClassName)$/], JSXOpeningElement[name.name=/^(Section|SectionGroup|SettingsRows|SettingsRowActions|Card|CardBlock|Stack|Links|ChartLayout)$/] > JSXSpreadAttribute, ImportSpecifier[imported.name='Section'][local.name!='Section'], ImportSpecifier[imported.name='SectionGroup'][local.name!='SectionGroup'], ImportSpecifier[imported.name='SettingsRows'][local.name!='SettingsRows'], ImportSpecifier[imported.name='Card'][local.name!='Card'], ImportSpecifier[imported.name='CardBlock'][local.name!='CardBlock'], ImportSpecifier[imported.name='Stack'][local.name!='Stack'], ImportSpecifier[imported.name='Links'][local.name!='Links'], ImportSpecifier[imported.name='ChartLayout'][local.name!='ChartLayout']",
    message:
      "Section, Card, CardBlock, Stack, Links and chart parts own their structural geometry. Use the closed role by its own name, with content and semantic attributes; never className, style, aliases or prop spreads."
  },
  {
    files: ["src/**/*.tsx"],
    forbid:
      "JSXOpeningElement[name.name=/^(SurfacePage|SurfaceHead|SurfaceBody|SurfaceNav|SurfaceFoot)$/] > JSXAttribute[name.name=/^(className|style|[A-Za-z]*ClassName)$/], JSXOpeningElement[name.name=/^(SurfacePage|SurfaceHead|SurfaceBody|SurfaceNav|SurfaceFoot)$/] > JSXSpreadAttribute, JSXOpeningElement[name.name=/^(Dialog|SystemSheet)$/] > JSXAttribute[name.name='bodyClassName']",
    message:
      "Surface parents own page, head, body, navigation and footer geometry. Use the closed reading/editor page or content/peek/plain/reading/review body policies; payload classes belong inside the body."
  },
  {
    files: ["src/**/*.tsx"],
    forbid:
      "Literal[value=/(^|\\s)(reading-peek__(scroll|bar|foot)|dialog__(body|footer)|settings-page-body|mw-ctx-content|automation-detail__footer(-spacer)?|change-sheet)(\\s|$)/], TemplateElement[value.raw=/(^|\\s)(reading-peek__(scroll|bar|foot)|dialog__(body|footer)|settings-page-body|mw-ctx-content|automation-detail__footer(-spacer)?|change-sheet)(\\s|$)/]",
    message:
      "Retired surface geometry belongs to SurfacePage, SurfaceBody, SurfaceNav or SurfaceFoot, never a feature wrapper."
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/features/settings/components/SettingsPage.tsx"],
    forbid:
      "JSXOpeningElement[name.name='table'] > JSXAttribute[name.name='className'] Literal[value='settings-table']",
    message:
      "SettingsTable owns Settings data-table scrolling, focused-cell reveal and row inset; do not restore a bare settings-table."
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: [
      "src/components/layout/**",
      "src/components/ui/ListRow.tsx",
      "src/components/ui/DocumentTabs.tsx"
    ],
    forbid: "ImportDeclaration[source.value=/(^|\\/)components\\/layout\\/Line$/]",
    message:
      "The Line is internal to the shared pieces: draw a head, a row or a tab with the piece built on it (SurfaceHead, ListRow, DocumentTabs), never the Line itself."
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    forbid:
      "ImportDeclaration[source.value=/(^|\\/)components\\/workspace\\/PeekBody$/], JSXOpeningElement[name.name='PeekBody']",
    message:
      "SurfaceBody kind=peek owns an ordinary peek's content scroller; do not restore a second PeekBody wrapper."
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/components/workspace/PeekSurface.tsx"],
    forbid:
      "JSXOpeningElement[name.name='PeekSurface'] JSXAttribute[name.name='className'] Literal[value=/surface-peek|z-\\[var\\(--z-peek\\)\\]|flex flex-col overflow-hidden/]",
    message:
      "PeekSurface owns the shared peek material, layer and stack flow; callers keep only placement classes."
  },
  {
    files: FEATURE,
    ignores: NOT_TESTS,
    baseline: "structure-props",
    forbid: `JSXOpeningElement[name.name=/^(${STRUCTURAL})$/] > JSXAttribute[name.name=/^(className|style|[A-Za-z]*ClassName)$/], JSXOpeningElement[name.name=/^(${STRUCTURAL})$/] > JSXSpreadAttribute`,
    message:
      "A structural piece (surface, head, section, card, row, stack, menu, popover, dialog) places and spaces its own children: pass it content and its closed props, never className, style or a spread. A value it lacks becomes a new row in its size table."
  },
  {
    files: FEATURE,
    ignores: NOT_TESTS,
    baseline: "control-spacing",
    forbid: `JSXOpeningElement[name.name=/^(${CONTROLS})$/] > JSXAttribute[name.name='className'] Literal[value=/${SPACING_CLASS}/]`,
    message:
      "A control carries no margin or padding class: its container's line places it (an end slot, a gap). Placement is the container's job, never a site value."
  }
];
