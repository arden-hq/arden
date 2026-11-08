#!/usr/bin/env node
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { transformSync } from "@babel/core";

// Lint holds most of this (oxlint.config.ts, react-hooks-js), but the lint
// plugin bundles its own copy of the compiler, and the two disagree: a `?.`,
// `??` or ternary inside a try block bails here and passes there. So this
// runs the build's compiler itself.

const src = join(import.meta.dirname, "../src");
// The build's own filter (@vitejs/plugin-react's reactCompilerPreset).
const CANDIDATE = /forwardRef|memo|\b(?:[A-Z]|use[A-Z0-9])/;
const REF_DECISION = "Refs";

const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter(
  (path) => /\.tsx?$/.test(path) && !path.endsWith(".d.ts")
);
const bailouts = [];
for (const path of files) {
  const file = join(src, path);
  const code = readFileSync(file, "utf8");
  if (!CANDIDATE.test(code)) continue;
  transformSync(code, {
    filename: file,
    babelrc: false,
    configFile: false,
    code: false,
    parserOpts: { plugins: ["typescript", "jsx"] },
    plugins: [
      [
        "babel-plugin-react-compiler",
        {
          panicThreshold: "none",
          logger: {
            logEvent(_filename, event) {
              if (event.kind !== "CompileError" && event.kind !== "PipelineError") return;
              const detail = event.detail?.options ?? event.detail ?? {};
              if (detail.category === REF_DECISION) return;
              const line = detail.loc?.start?.line ?? event.fnLoc?.start?.line ?? 0;
              const reason = String(detail.reason ?? detail.message ?? event.data ?? "").split(
                "\n"
              )[0];
              bailouts.push(`${relative(process.cwd(), file)}:${line}  ${reason}`);
            }
          }
        }
      ]
    ]
  });
}
if (bailouts.length > 0) {
  console.error(
    `React Compiler skips ${bailouts.length} function(s); each ships unmemoized:\n  ${bailouts.join("\n  ")}`
  );
  process.exit(1);
}
console.log(`React Compiler: every candidate compiles (${files.length} files).`);
