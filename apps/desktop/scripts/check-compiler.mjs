import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, relative } from "node:path";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { transformSync } from "@babel/core";
import { readJsonFileSync } from "../../../tooling/json-edge.mjs";

const COMPILER_EVENT_KIND = Object.freeze({
  compileError: "CompileError",
  pipelineError: "PipelineError"
});

const src = join(import.meta.dirname, "../src");
const REACT_COMPILER_PRESET_FILTER = /forwardRef|memo|\b(?:[A-Z]|use[A-Z0-9])/;
const REF_DECISION = "Refs";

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
              if (
                event.kind !== COMPILER_EVENT_KIND.compileError &&
                event.kind !== COMPILER_EVENT_KIND.pipelineError
              )
                return;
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

const check = (work) => work.map(({ path, code }) => bailoutsIn(path, code));

if (!isMainThread) {
  parentPort.postMessage(check(workerData));
} else {
  const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter(
    (path) => /\.tsx?$/.test(path) && !path.endsWith(".d.ts")
  );

  const sha = (text) => createHash("sha256").update(text).digest("hex");
  const lock = readFileSync(join(import.meta.dirname, "../../../bun.lock"), "utf8");
  const scriptKey = sha(`${lock}\n${readFileSync(new URL(import.meta.url), "utf8")}`);
  const cachePath = join(
    import.meta.dirname,
    "../../../node_modules/.cache/check-compiler/clean.json"
  );
  const noCache = { key: "", clean: [] };
  const readCache = () => {
    try {
      return readJsonFileSync(cachePath);
    } catch {
      return noCache;
    }
  };
  const cached = readCache();
  const knownClean = new Set(cached.key === scriptKey ? cached.clean : []);

  const clean = [];
  const work = [];
  for (const path of files) {
    const code = readFileSync(join(src, path), "utf8");
    if (!REACT_COMPILER_PRESET_FILTER.test(code)) continue;
    const hash = sha(`${path}\n${code}`);
    if (knownClean.has(hash)) clean.push(hash);
    else work.push({ path, code, hash });
  }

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
