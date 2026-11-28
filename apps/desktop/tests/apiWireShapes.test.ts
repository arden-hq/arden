import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ChatReceipt, HistoryResponse, TurnWorkResponse } from "@arden-hq/protocol/chat";
import type { Space } from "@/api/types";

const ORIGINAL_FETCH = globalThis.fetch;
const replies = new Map<string, unknown>();

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
  Reflect.set(window, "ardenDesktop", {
    service: {
      access: async () => ({
        status: "ready",
        serverUrl: "http://127.0.0.1:41998",
        capability: "test-capability"
      }),
      state: async () => ({ status: "ready", revision: 1, suspended: false, detail: null, migration: null }),
      onState: () => () => {}
    }
  });
  Reflect.set(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return new Response(JSON.stringify(replies.get(url.pathname.replace(/^\/api/, "")) ?? null), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  });
});

afterAll(async () => {
  globalThis.fetch = ORIGINAL_FETCH;
  Reflect.deleteProperty(window, "ardenDesktop");
  await GlobalRegistrator.unregister();
});

const { apiJson } = await import("@/api/core");
const { getServerModels } = await import("@/api/settings");
const { getModelEndpointsApi, saveModelEndpointApi } = await import("@/api/modelEndpoints");

const searchEndpointWire = {
  kind: "search",
  base_url: "http://127.0.0.1:9000/v1",
  format: "openai-embeddings",
  model: "embed",
  input: "text",
  auth: { kind: "bearer" },
  health: { state: "works" }
} as const;

test("the model catalog reaches the app as providers, from the server's groups", async () => {
  replies.set("/models", {
    models: ["gpt-5", "gpt-5-mini"],
    names: { "gpt-5": "GPT-5", "gpt-5-mini": "GPT-5 mini" },
    groups: [{ provider: "openai", label: "OpenAI", models: ["gpt-5", "gpt-5-mini"] }],
    reasoning_efforts: { "gpt-5": ["low", "high"], "gpt-5-mini": [] }
  });
  const catalog = await getServerModels();
  expect(catalog.providers.map((provider) => provider.id)).toEqual(["openai"]);
  expect(catalog.providers[0]?.models.map((model) => model.name)).toEqual(["GPT-5", "GPT-5 mini"]);
});

test("model endpoints reach the app with camel-case fields", async () => {
  replies.set("/model-endpoints", {
    search: { state: "saved", endpoint: searchEndpointWire },
    chat: []
  });
  const endpoints = await getModelEndpointsApi();
  expect(endpoints.search.state === "saved" && endpoints.search.endpoint.baseUrl).toBe(
    searchEndpointWire.base_url
  );
});

test("a saved search endpoint reaches the app with camel-case fields", async () => {
  replies.set("/model-endpoints/search", { result: "saved", endpoint: searchEndpointWire });
  const saved = await saveModelEndpointApi("search", {
    baseUrl: searchEndpointWire.base_url,
    format: "openai-embeddings",
    model: "embed",
    input: "text",
    auth: { kind: "keep" }
  });
  expect(saved.result === "saved" && saved.endpoint.baseUrl).toBe(searchEndpointWire.base_url);
});

type WireRest<T> = Parameters<typeof apiJson<T>> extends [string, ...infer Rest] ? Rest : never;
type TakesPathOnly<T> = [] extends WireRest<T> ? true : false;

test("apiJson refuses every shape a protocol decoder produces", () => {
  const space: TakesPathOnly<Space> = false;
  const receipt: TakesPathOnly<ChatReceipt> = false;
  const unchecked: TakesPathOnly<unknown> = true;
  const history: TakesPathOnly<HistoryResponse> = false;
  const turnWork: TakesPathOnly<TurnWorkResponse> = false;
  expect([space, receipt, unchecked, history, turnWork]).toEqual([false, false, true, false, false]);
});

test("the apiJson guard lists every protocol decoder module", () => {
  const protocolSource = join(import.meta.dir, "../node_modules/@arden-hq/protocol/src");
  const decoderExports = (directory: string): string[] =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return decoderExports(path);
      if (entry.name !== "index.ts") return [];
      return [...readFileSync(path, "utf8").matchAll(/^export const (\w+Decoders)\b/gm)].map(
        (match) => match[1] ?? ""
      );
    });
  const guard = readFileSync(join(import.meta.dir, "../src/api/core.ts"), "utf8");
  const missing = decoderExports(protocolSource).filter(
    (name) => !guard.includes(`DecoderOutput<typeof ${name}>`)
  );
  expect(missing).toEqual([]);
});

test("a history or turn-work reply with a malformed transcript is refused", async () => {
  const { getChatHistoryApi, getTurnWorkApi } = await import("@/api/chat");
  const { HISTORY_WINDOW, TURN_WORK_VIEW } = await import("@arden-hq/protocol/chat");
  const page = { has_more_before: false, has_more_after: false, bounds: { kind: "empty" } };
  const history = {
    messages: [],
    active_work_tail: { kind: "idle" },
    runtime: {
      session_id: "s-1",
      latest_event_seq: 1,
      checkpoint_seq: 1,
      active_run: { kind: "idle" },
      blocking_work: false,
      pending_approvals: [],
      pending_connections: []
    },
    page,
    context_budget: {
      kind: "unresolved",
      model: { kind: "unselected" },
      input_tokens: 0,
      message_count: 0
    },
    turn_shells: [],
    transcript: { rows: [{ role: "activity", id: "a" }], active_activity_id: null }
  };
  replies.set("/session/history", history);
  replies.set("/session/turn-work", {
    turn_id: "t-1",
    messages: [],
    page,
    transcript: { kind: "projected" }
  });
  await expect(getChatHistoryApi({ sessionId: "s-1", limit: 10 })).rejects.toThrow();
  await expect(getTurnWorkApi({
      sessionId: "s-1",
      turnId: "t-1",
      limit: 10,
      window: { kind: HISTORY_WINDOW.latest },
      view: TURN_WORK_VIEW.full
    })).rejects.toThrow();
  replies.set("/session/history", { ...history, transcript: { rows: [], active_activity_id: null } });
  await expect(getChatHistoryApi({ sessionId: "s-1", limit: 10 })).resolves.toMatchObject({
    transcript: { rows: [] }
  });
});
