import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";

const root = resolve(import.meta.dirname, "..");
const src = join(root, "apps/desktop/src");

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });

const NATIVE_BUTTON_TRIGGERS = new Set([
  "Combobox.Trigger",
  "Collapsible.Trigger",
  "Select.Trigger",
  "BaseSelect.Trigger",
  "Dialog.Trigger",
  "BaseDialog.Trigger",
  "Popover.Trigger",
  "Menu.Trigger"
]);

const DIV_BY_DEFAULT_COMPONENTS = new Set(["SetupRow", "ListRow"]);

const hasAttribute = (node, source, name, expectedText) =>
  node.attributes.properties.some((prop) => {
    if (!ts.isJsxAttribute(prop) || prop.name.getText(source) !== name) return false;
    if (expectedText === undefined) return true;
    return prop.initializer?.getText(source) === expectedText;
  });

const findings = [];

for (const path of walk(src).filter((file) => file.endsWith(".tsx"))) {
  const code = readFileSync(path, "utf8");
  if (!code.includes("@base-ui/react")) continue;
  const source = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const visit = (node) => {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      NATIVE_BUTTON_TRIGGERS.has(node.tagName.getText(source))
    ) {
      const nativeButtonFalse = hasAttribute(node, source, "nativeButton", "{false}");
      const renderAttr = node.attributes.properties.find(
        (prop) => ts.isJsxAttribute(prop) && prop.name.getText(source) === "render"
      );
      if (!nativeButtonFalse && renderAttr?.initializer) {
        const inspectRender = (inner) => {
          if (ts.isJsxOpeningElement(inner) || ts.isJsxSelfClosingElement(inner)) {
            const tag = inner.tagName.getText(source);
            if (
              DIV_BY_DEFAULT_COMPONENTS.has(tag) &&
              !hasAttribute(inner, source, "as", '"button"') &&
              !hasAttribute(inner, source, "as", "'button'")
            ) {
              const line = source.getLineAndCharacterOfPosition(inner.getStart(source)).line + 1;
              findings.push(
                `${relative(src, path)}:${line}  <${node.tagName.getText(source)}> defaults to nativeButton=true but renders <${tag}> without as="button"`
              );
            }
          }
          ts.forEachChild(inner, inspectRender);
        };
        inspectRender(renderAttr.initializer);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

if (findings.length > 0) {
  for (const line of findings) console.error(line);
  console.error(
    `\nbaseui-triggers: ${findings.length} Base UI nativeButton trigger mismatch(es). Pass as="button" on the rendered component or nativeButton={false} on the trigger.`
  );
  process.exit(1);
}

console.log("baseui-triggers: all Base UI triggers match their rendered element");
