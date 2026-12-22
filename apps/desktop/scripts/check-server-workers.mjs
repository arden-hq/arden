import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { enginePackage } from "./engine.mjs";

const serverDist = pathToFileURL(`${enginePackage("server")}/dist/`);
const { encodePng, pngSize } = await import(new URL("lib/png.js", serverDist).href);
const { OPENAI_IMAGE_INPUT } = await import(new URL("lib/prompt-image.js", serverDist).href);

async function firstReply(name, workerData, request) {
  const worker = new Worker(new URL(`../dist/server/${name}`, import.meta.url), { workerData });
  try {
    return await new Promise((resolve, reject) => {
      worker.once("message", resolve);
      worker.once("error", reject);
      worker.once("exit", (code) => reject(new Error(`${name} exited without a result (${code})`)));
      if (request !== undefined) worker.postMessage(request);
    });
  } finally {
    await worker.terminate();
  }
}

const image = await firstReply("prompt-image-worker.js", {
  data: encodePng({ width: 3000, height: 40, pixels: new Uint8Array(3000 * 40 * 4) }).toString(
    "base64"
  ),
  limits: OPENAI_IMAGE_INPUT
});
assert.deepEqual(pngSize(Buffer.from(image.data, "base64")), { width: 2048, height: 27 });

const script = await firstReply(
  "code-mode-worker.js",
  { memoryLimitBytes: 64 * 1024 * 1024 },
  {
    id: 0,
    kind: "run",
    input: {
      program: { kind: "code", source: "return 6 * 7" },
      nowMs: 0,
      maxSyncSliceMs: 2000,
      maxTotalCpuMs: 2000
    }
  }
);
assert.deepEqual(script, {
  type: "done",
  id: 0,
  output: { kind: "settled", envelope: '{"ok":true,"value":42}' }
});
console.log("Staged server workers passed");
