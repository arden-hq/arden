#!/usr/bin/env node
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, relative } from "node:path";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { transformSync } from "@babel/core";

// Lint holds most of this (oxlint.config.ts, react-hooks-js), but the lint
// plugin bundles its own copy of the compiler, and the two disagree: a `?.`,
// `??` or ternary inside a try block bails here and passes there. So this
// runs the build's compiler itself.

const src = join(import.meta.dirname, "../src");
// The build's own filter (@vitejs/plugin-react's reactCompilerPreset).
const CANDIDATE = /forwardRef|memo|\b(?:[A-Z]|use[A-Z0-9])/;
const REF_DECISION = "Refs";

/** The functions the compiler skips in one file, as `path:line  reason`. */
const bailoutsIn = (path, code) => {
  const file = join(src, path);
  const bailouts = [];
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
  return bailouts;
};

/** Each file's bailouts, in the order given. */
const check = (work) => work.map(({ path, code }) => bailoutsIn(path, code));

if (!isMainThread) {
  parentPort.postMessage(check(workerData));
} else {
  const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter(
    (path) => /\.tsx?$/.test(path) && !path.endsWith(".d.ts")
  );

  // The compiler reads one file at a time, so a file that compiled clean stays clean until its
  // text, a dependency or this script changes. bun.lock names every installed version and patch
  // (the compiler, Babel and its parser), so it and this script make the key. Only clean files are kept.
  const sha = (text) => createHash("sha256").update(text).digest("hex");
  const lock = readFileSync(join(import.meta.dirname, "../../../bun.lock"), "utf8");
  const scriptKey = sha(`${lock}\n${readFileSync(new URL(import.meta.url), "utf8")}`);
  const cachePath = join(
    import.meta.dirname,
    "../../../node_modules/.cache/check-compiler/clean.json"
  );
  let cached = { key: "", clean: [] };
  try {
    cached = JSON.parse(readFileSync(cachePath, "utf8"));
  } catch {
    // No cache yet, or an unreadable one: compile everything.
  }
  const knownClean = new Set(cached.key === scriptKey ? cached.clean : []);

  const clean = [];
  const work = [];
  for (const path of files) {
    const code = readFileSync(join(src, path), "utf8");
    if (!CANDIDATE.test(code)) continue;
    const hash = sha(`${path}\n${code}`);
    if (knownClean.has(hash)) clean.push(hash);
    else work.push({ path, code, hash });
  }

  // One thread compiled every file in 19 s. A thread starts cold, so more than four gained nothing,
  // and a short list is faster on this thread than a thread is to start.
  const threads =
    work.length < 64 ? 1 : Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));
  const shares = Array.from({ length: threads }, (_, share) =>
    work.filter((_, index) => index % threads === share)
  );
  const results =
    threads === 1
      ? [check(work)]
      : await Promise.all(
          shares.map(
            (share) =>
              new Promise((done, fail) => {
                const worker = new Worker(new URL(import.meta.url), { workerData: share });
                worker.once("message", done);
                worker.once("error", fail);
                worker.once("exit", (code) => {
                  if (code !== 0) fail(new Error(`check-compiler worker exited with code ${code}`));
                });
              })
          )
        );

  const bailouts = [];
  results.forEach((result, share) =>
    result.forEach((found, index) => {
      if (found.length === 0) clean.push(shares[share][index].hash);
      else bailouts.push(...found);
    })
  );
  mkdirSync(dirname(cachePath), { recursive: true });
  writeFileSync(cachePath, JSON.stringify({ key: scriptKey, clean }));

  if (bailouts.length > 0) {
    console.error(
      `React Compiler skips ${bailouts.length} function(s); each ships unmemoized:\n  ${bailouts.sort().join("\n  ")}`
    );
    process.exit(1);
  }
  console.log(`React Compiler: every candidate compiles (${files.length} files).`);
}
