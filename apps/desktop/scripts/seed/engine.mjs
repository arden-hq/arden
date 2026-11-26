import { randomBytes } from "node:crypto";
import { assertThrowawayDatabase } from "../ephemeral-profile.mjs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { engineRoot } from "../engine.mjs";
import { parseJson } from "../../../../tooling/json-edge.mjs";

const freshAccess = () => ({
  host: "app",
  capability: randomBytes(32).toString("base64url"),
  rendererOrigin: "http://127.0.0.1",
  cliCapability: randomBytes(32).toString("base64url"),
  phoneCapability: randomBytes(32).toString("base64url")
});
const bodyText = (body) => {
  if (body === undefined) return undefined;
  return body.raw !== undefined ? body.raw : JSON.stringify(body);
};
const CAPABILITY_HEADER = "x-arden-local-capability";

export async function openEngine(databasePath) {
  assertThrowawayDatabase(databasePath);
  const root = engineRoot();
  const load = (file) => import(pathToFileURL(join(root, file)).href);
  const effect = await load("node_modules/effect/dist/index.js");
  const server = await load("apps/server-ts/dist/runtime/layers.js");
  const access = freshAccess();
  const scope = effect.Scope.makeUnsafe("sequential");
  const opened = await effect.Effect.runPromise(
    server.openServer({ port: 0, databasePath, sharedSkillRoots: [], localAccess: access }, scope)
  );
  const base = `http://127.0.0.1:${opened.address.port}`;
  const api = async (method, path, body) => {
    const response = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json", [CAPABILITY_HEADER]: access.capability },
      body: bodyText(body)
    });
    const text = await response.text();
    if (response.status >= 300) {
      throw new Error(`${method} ${path} -> ${response.status} ${text.slice(0, 500)}`);
    }
    return text === "" ? undefined : parseJson(text);
  };
  const run = (program) =>
    effect.Effect.runPromise(
      program.pipe(effect.Effect.provide(effect.Layer.succeedContext(opened.context)))
    );
  const service = async (file, name) => (await load(`apps/server-ts/dist/${file}`))[name];
  const close = async () => {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await effect.Effect.runPromise(server.closeServer(opened));
    await new Promise((resolve) => setTimeout(resolve, 2000));
  };
  return { api, run, service, effect, close, load: (file) => load(`apps/server-ts/dist/${file}`) };
}

export async function openStores(databasePath, endpoint) {
  assertThrowawayDatabase(databasePath);
  const root = engineRoot();
  const load = (file) => import(pathToFileURL(join(root, file)).href);
  const effect = await load("node_modules/effect/dist/index.js");
  const engine = (file) => load(`apps/server-ts/dist/${file}`);
  const { sqliteStoresLayer } = await engine("persistence/sqlite/layer.js");
  const { PersistenceWriteQueue } = await engine("persistence/write-queue.js");
  const { automationRulesLayer } = await engine("automations/rules.js");
  const { chatRulesLayer } = await engine("chat/rules.js");
  const { ConversationArtifacts } = await engine("artifacts/conversation.js");
  const { chatGroups, serverModels } = await engine("models/endpoints/chat.js");
  const { decodeModelHostSource, EMPTY_MODEL_HOST_SOURCE } = await engine("models/host.js");
  const { Layer, Effect } = effect;
  const group = chatGroups([endpoint]).get(endpoint.id);
  if (group === undefined) throw new Error("The seeded model server has no provider group");
  const { models } = serverModels({
    stored: endpoint,
    group,
    key: undefined,
    fetch,
    report: () => undefined
  });
  const modelHost = await Effect.runPromise(
    decodeModelHostSource({
      models,
      defaults: { ...EMPTY_MODEL_HOST_SOURCE.host.defaults, chatModelId: models[0].id }
    })
  );
  const stores = sqliteStoresLayer({
    filename: databasePath,
    dataDir: dirname(databasePath),
    managedOutputs: join(dirname(databasePath), "managed-outputs"),
    models: modelHost
  }).pipe(
    Layer.provide(Layer.merge(automationRulesLayer, chatRulesLayer)),
    Layer.provide(PersistenceWriteQueue.layer)
  );
  const layer = Layer.merge(
    stores,
    ConversationArtifacts.layer(join(dirname(databasePath), "conversations"))
  );
  const run = (program) => Effect.runPromise(program.pipe(Effect.provide(layer)));
  return { run, effect, load: engine, lib: load };
}
