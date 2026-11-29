import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";


export const PORT = Number(process.argv[2] ?? 9336);

export const OUT = path.resolve(process.argv[3] ?? mkdtempSync(path.join(tmpdir(), "arden-card-live-")));

export const NUMBER = "4242424242424242";

export const CODE = "737";

export const MODEL = `fake-agent-${Date.now()}`;

export const START_THE_APP_FIRST =
  "start the dev app first: cd apps/desktop && ARDEN_TOUCH_ID_STANDIN=approve bun run dev --ephemeral --remote-debugging-port=9336, then node docs/vault/card-live-check.mjs 9336 <output folder>";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const results = [];

export const check = (name, pass, detail = "") => {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};
