/** @type {import("../lint.contracts.mjs").SourceContract[]} */
export default [
  {
    files: ["src/app/main.tsx"],
    require: "ImportDeclaration[source.value='@fontsource-variable/geist-mono']",
    message: "The renderer bundles Geist Mono (@fontsource-variable/geist-mono)."
  },
  {
    files: ["src/app/main.tsx"],
    forbid: "ImportDeclaration[source.value=/source-serif-4/]",
    message: "No serif face is bundled: display sizes are Geist."
  },
  {
    files: ["src/lib/shell/route.ts"],
    require:
      "VariableDeclarator[id.name='key'] > ConditionalExpression[consequent.type='TemplateLiteral'][consequent.quasis.0.value.raw='space:'][alternate.name='workspace']",
    message:
      "The route key is `space:<id>` in a Space room, otherwise the workspace kind — never the session."
  },
  {
    files: ["src/app/shell/useBrowserShell.ts"],
    require:
      "BinaryExpression[left.name='workspace'][right.object.name='SHELL_WORKSPACE'][right.property.name='space']",
    message: 'A Space room counts as a chat surface (workspace === "space").'
  },
  {
    files: ["src/app/shell/WorkspaceShell.tsx"],
    require:
      "JSXElement[openingElement.name.name='WorkspaceStage'] JSXOpeningElement[name.name='WorkspaceRouteHost']",
    message: "Pages render on the WorkspaceStage through the WorkspaceRouteHost."
  },
  {
    files: ["src/app/App.tsx", "src/app/overlays.tsx", "src/app/shell/WorkspaceShell.tsx"],
    forbid:
      "Identifier[name=/^(SpaceNeedsYou|SpaceBoardSection|SpaceSetup|spaceContent)$/], JSXIdentifier[name=/^(SpaceNeedsYou|SpaceBoardSection|SpaceSetup)$/]",
    message:
      "The shell mounts no Space panel, board section or setup: the Space is its conversation, the inspector is shared."
  },
  {
    files: [
      "src/app/MarkdownViewer.tsx",
      "src/features/automations/components/AutomationsModal.tsx"
    ],
    forbid:
      "Literal[value=/text-md leading-\\[1\\.6\\]/], TemplateElement[value.raw=/text-md leading-\\[1\\.6\\]/]",
    message: "No utility type stack around Markdown: typeset.css sets the prose."
  },
  {
    files: ["src/app/shell/WorkspaceShell.tsx"],
    require:
      "JSXOpeningElement[name.name='BrowserBackgroundPreview'] > JSXAttribute[name.name='turnBrowserEngaged'] MemberExpression[property.name='turnEngaged']",
    message:
      "The corner preview's turnBrowserEngaged reads the turn's browser engagement (browser.turnEngaged)."
  },
  {
    files: ["src/app/main.tsx", "src/app/quick-capture-main.tsx"],
    require:
      "JSXAttribute[name.name='value'] Property[key.name='strokeWidth'][value.name='ICON_STROKE']",
    message: "The root's IconContext seeds strokeWidth: ICON_STROKE, the one weight."
  },
  {
    files: ["src/app/main.tsx", "src/app/quick-capture-main.tsx"],
    forbid:
      "Property[key.name='strokeWidth'][value.type='Literal'], JSXAttribute[name.name='strokeWidth'] > JSXExpressionContainer > Literal, JSXAttribute[name.name='strokeWidth'][value.type='Literal']",
    message: "No numeric stroke weight at a root: ICON_STROKE is the only number."
  },
  {
    files: ["src/app/QuickCapture.tsx"],
    require:
      "JSXAttribute[name.name='initial'] > JSXExpressionContainer > Identifier[name='POSE_SHEET_IN']",
    message: "The capture card enters from the shared sheet pose (POSE_SHEET_IN)."
  },
  {
    files: ["src/app/QuickCapture.tsx"],
    require:
      "JSXAttribute[name.name='transition'] > JSXExpressionContainer > ConditionalExpression[consequent.name='SHEET_EXIT_TRANSITION'][alternate.name='SHEET_ENTER_TRANSITION']",
    message:
      "The capture card moves on the shared sheet transitions: SHEET_EXIT_TRANSITION leaving, SHEET_ENTER_TRANSITION arriving."
  },
  {
    files: ["src/app/QuickCapture.tsx"],
    forbid:
      "Identifier[name=/^(captureScreen|ResizeObserver|useResizeObserver)$/], MemberExpression[property.name='resize']",
    message:
      "Quick Capture neither captures the screen nor resizes its window: the fixed window cannot clip the card."
  }
];
