import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { enginePackage } from "./engine.mjs";

const serverDist = pathToFileURL(`${enginePackage("server")}/dist/`);
const { encodePng } = await import(new URL("content/png.js", serverDist).href);
const { pngSize } = await import(new URL("lib/png-size.js", serverDist).href);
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

const limits = OPENAI_IMAGE_INPUT;
const bytes = encodePng({ width: 3000, height: 40, pixels: new Uint8Array(3000 * 40 * 4) });
const image = await firstReply("content-worker.js", undefined, {
  id: 0,
  kind: "png",
  input: { bytes, limits }
});
assert.deepEqual(pngSize(image.output.data), { width: 2048, height: 27 });

const html = "<title>T</title><p>Hello <b>there</b></p>";
const page = await firstReply("content-worker.js", undefined, {
  id: 0,
  kind: "html",
  input: { html, format: "markdown" }
});
assert.deepEqual(page.output, { content: "Hello **there**", title: "T" });

const pdf = await firstReply("content-worker.js", undefined, {
  id: 0,
  kind: "pdf",
  input: Buffer.from(
    "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] >>\nendobj\ntrailer\n<< /Root 1 0 R /Size 4 >>\n"
  )
});
assert.deepEqual(pdf.output, { kind: "no_text", pages: 1 });

const script = await firstReply(
  "code-mode-worker.js",
  { memoryLimitBytes: 64 * 1024 * 1024 },
  {
    id: 0,
    kind: "run",
    input: {
      harness: "return 6 * 7",
      nowMs: 0,
      maxSyncSliceMs: 2000,
      maxTotalCpuMs: 2000,
      maxOutputBytes: 1024
    }
  }
);
assert.deepEqual(script, {
  type: "done",
  id: 0,
  output: { kind: "settled", envelope: '{"ok":true,"value":42}' }
});
console.log("Staged server workers passed");
