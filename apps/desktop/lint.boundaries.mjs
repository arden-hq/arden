
export const noRawInputField = [
  {
    selector:
      "JSXOpeningElement[name.name=/^(input|textarea)$/] JSXAttribute[name.name='className'] Literal[value=/input-field/]",
    message:
      "Ad-hoc input chrome: use <Input>/<Textarea>/<Field> from @/components/ui instead of a raw <input>/<textarea> with the .input-field class.",
  },
  {
    selector:
      "JSXOpeningElement[name.name=/^(input|textarea)$/] JSXAttribute[name.name='className'] TemplateElement[value.raw=/input-field/]",
    message:
      "Ad-hoc input chrome: use <Input>/<Textarea>/<Field> from @/components/ui instead of a raw <input>/<textarea> with the .input-field class.",
  },
];

const dataLayer = {
  regex: "^@/(stores|actions|api|session-sync)(/|$)",
  allowTypeImports: true,
  message:
    "components/ui is props-only: move a store-aware widget to components/domain (shared) or its feature, and pass data and callbacks in as props."
};
const domainWidget = (except) => ({
  group: ["@/components/domain/**", ...except.map((name) => `!@/components/domain/${name}`)],
  message: "components/ui may not import components/domain: a primitive that needs a domain widget is a domain widget."
});

export const pureUiImports = { patterns: [dataLayer, domainWidget([])] };

export const markdownRendererImports = {
  patterns: [
    dataLayer,
    domainWidget(["MemoryLink", "RemoteImage", "SourceList", "ProseLink"])
  ]
};
