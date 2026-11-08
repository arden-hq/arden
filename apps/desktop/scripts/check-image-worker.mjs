import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

const serverDist = pathToFileURL(
  `${realpathSync(new URL("../node_modules/@arden-hq/server", import.meta.url))}/dist/`
);
const { encodePng, pngSize } = await import(new URL("lib/png.js", serverDist).href);
const { OPENAI_IMAGE_INPUT } = await import(new URL("lib/prompt-image.js", serverDist).href);

const worker = new Worker(new URL("../dist/server/prompt-image-worker.js", import.meta.url), {
  workerData: {
    data: encodePng({ width: 3000, height: 40, pixels: new Uint8Array(3000 * 40 * 4) }).toString(
      "base64"
    ),
    limits: OPENAI_IMAGE_INPUT
  }
});
try {
  const reply = await new Promise((resolve, reject) => {
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", (code) =>
      reject(new Error(`Image worker exited without a result (${code})`))
    );
  });
  assert.deepEqual(pngSize(Buffer.from(reply.data, "base64")), { width: 2048, height: 27 });
  console.log("Staged image worker passed");
} finally {
  await worker.terminate();
}
