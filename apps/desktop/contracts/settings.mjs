/** @type {import("../lint.contracts.mjs").SourceContract[]} */
export default [
  {
    files: ["src/features/settings/components/SettingsModal.tsx"],
    forbid: "Literal[value=/blur\\(/]",
    message: "The Settings modal never blurs."
  },
  {
    files: [
      "src/features/settings/components/GoogleServiceCard.tsx",
      "src/features/settings/components/GoogleConnectionManage.tsx",
      "src/features/settings/components/mcp/McpPresetRow.tsx",
      "src/features/settings/components/mcp/McpPresetManage.tsx",
      "src/features/settings/components/mcp/ServerForm.tsx",
      "src/features/settings/components/mcp/McpServerRow.tsx"
    ],
    forbid:
      "Identifier[name='closeSettings'], CallExpression[callee.name='closePanel'][arguments.0.value='settings']",
    message: "Connection controls work inside Settings; they never close it."
  },
  {
    files: ["src/features/settings/components/mcp/McpServerRow.tsx"],
    require: "CallExpression[callee.name='reconnectMcpServer']",
    message: "A server row reconnects its server (reconnectMcpServer)."
  },
  {
    files: ["src/features/settings/components/mcp/McpServerRow.tsx"],
    require: "CallExpression[callee.name='startMcpOAuth']",
    message: "A server row starts its own OAuth (startMcpOAuth)."
  },
  {
    files: ["src/features/settings/components/mcp/ServerForm.tsx"],
    require:
      "CallExpression[callee.name='openAuthorization'] > MemberExpression[object.name='result'][property.name='authorizationUrl']",
    message:
      "Saving an OAuth server opens its authorization URL (openAuthorization(result.authorizationUrl))."
  },
  {
    files: ["src/features/settings/components/mcp/ServerForm.tsx"],
    require: "JSXOpeningElement[name.name='ToolsSection']",
    message: "An edited server lists its tools (ToolsSection)."
  },
  {
    files: ["src/features/settings/components/ModelsTab.tsx"],
    require:
      "JSXOpeningElement[name.name='ModelPicker']:has(JSXAttribute[name.name='appearance'][value.value='field']):has(JSXAttribute[name.name='side'][value.value='bottom'])",
    message:
      'Settings chooses a model with the shared ModelPicker as a field (appearance="field") that opens below (side="bottom").'
  }
];
