import { expect, mock, test } from "bun:test";

const replies = new Map<string, unknown>();

void mock.module("@/api/daemon", () => ({
  daemonClient: () => ({
    request: async ({ path }: { readonly path: string }) => ({
      ok: true,
      status: 200,
      contentType: "application/json",
      data: replies.get(path),
      text: ""
    })
  })
}));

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
