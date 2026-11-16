import { globSync, readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";

const engine = (name) =>
  realpathSync(resolve(import.meta.dirname, "../node_modules/@arden-hq", name));
const protocol = engine("protocol");
const server = engine("server");
const read = (root, path) => readFileSync(resolve(root, path), "utf8");
const names = new Set(
  [
    ...read(protocol, "src/views/tool-words.ts").matchAll(/^ {2}([a-z][a-z0-9_]*): \{/gm),
    ...read(protocol, "src/tools/display.ts").matchAll(/^ {2}([a-z][a-z0-9_]*): \{/gm),
    // A linked engine has `src`; the published package has only `dist`. Read both, so the
    // rule knows the same tool names in CI as on a machine with a local engine. Before
    // this, the published package gave no server tool names and a needed disable comment
    // was reported as unused (engine 0.2.0, 2026-11-16).
    ...globSync(["src/tools/**/*.ts", "dist/tools/**/*.js"], { cwd: server }).flatMap((path) => [
      ...read(server, path).matchAll(/\bname: "([a-z][a-z0-9_]*)"/g)
    ])
  ]
    .map((match) => match[1])
    .filter((name) => name.includes("_"))
);

const TOOL_NAMES = [...names].sort().join("|");

/** @type {import("../lint.contracts.mjs").SourceContract[]} */
export default [
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/**/*.test.{ts,tsx}", "src/stores/applied-file-edit.ts"],
    forbid: `Literal[value=/^(${TOOL_NAMES})$/]`,
    message:
      "Never decide what to draw from a tool's name: declare the fact once in the tool's server metadata (`display`, in @arden-hq/protocol) and read it with toolDisplay() from domain/tool-display.ts."
  }
];
