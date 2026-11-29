import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { assertFreshThrowawayProfile } from "./ephemeral-profile.mjs";
import { seedChats } from "./seed/chats.mjs";
import { openEngine, openStores } from "./seed/engine.mjs";
import { seedModelEndpoint, seedRecords } from "./seed/records.mjs";
import { seedAutomations } from "./seed/settings.mjs";
import { seedWorkspace } from "./seed/workspace.mjs";

export async function seedProfile(dataDir, modelUrl) {
  assertFreshThrowawayProfile(dataDir);
  const keepAlive = setInterval(() => {}, 1000);
  try {
    return await seedAll(dataDir, modelUrl);
  } finally {
    clearInterval(keepAlive);
  }
}

async function seedAll(dataDir, modelUrl) {
  mkdirSync(dataDir, { recursive: true });
  const databasePath = join(dataDir, "arden.db");
  const engine = await openEngine(databasePath);
  let spaces;
  let automations;
  try {
    spaces = await seedWorkspace(engine);
    automations = await seedAutomations(engine);
  } finally {
    await engine.close();
  }
  const endpoint = seedModelEndpoint(modelUrl);
  const stores = await openStores(databasePath, endpoint);
  await seedChats(stores, spaces);
  await seedRecords(stores, automations, endpoint);
  return spaces;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const dataDir = process.argv[2];
  if (dataDir === undefined) throw new Error("usage: node seed-profile.mjs <data dir> <model url>");
  const modelUrl = process.argv[3];
  if (modelUrl === undefined)
    throw new Error("usage: node seed-profile.mjs <data dir> <model url>");
  await seedProfile(dataDir, modelUrl);
  process.exit(0);
}
