// Run: bun test (from apps/desktop). The pure parts of Settings → Models → Model servers.
import { describe, expect, test } from "bun:test";
import type {
  ChatEndpointCheck,
  ChatModelEndpoint,
  ChatEndpointCheckFailure
} from "@arden-hq/protocol/model-endpoints";
import {
  checkWords,
  LLAMA_CPP_ADDRESS,
  openServerForm,
  parseModelNames,
  readServerForm,
  serverDetail,
  serverFormWords,
  serverKeepsKey,
  withServerService,
  type ServerForm
} from "@/features/settings/lib/modelServers";

const server = (patch: Partial<ChatModelEndpoint>): ChatModelEndpoint => ({
  kind: "chat",
  id: "s1",
  service: "llama.cpp",
  baseUrl: "http://127.0.0.1:8080/v1",
  host: "127.0.0.1:8080",
  group: "llama.cpp",
  auth: { kind: "none" },
  models: [{ id: "gemma", contextWindow: 32_768, imageInput: false }],
  skipped: [],
  health: { state: "works" },
  ...patch
});

const openrouter = server({
  service: "openrouter",
  baseUrl: "https://openrouter.ai/api/v1",
  host: "openrouter.ai",
  group: "OpenRouter",
  auth: { kind: "bearer" },
  models: [
    { id: "openai/gpt-6-luna", contextWindow: 400_000, imageInput: true },
    { id: "anthropic/claude-haiku-5.5", contextWindow: 200_000, imageInput: true }
  ]
});

const form = (patch: Partial<ServerForm>): ServerForm => ({ ...openServerForm(undefined), ...patch });

describe("parseModelNames", () => {
  test("splits on commas, trims, drops blanks and repeats in first-seen order", () => {
    expect(parseModelNames(" a/b , c,, a/b ,  d ,")).toEqual(["a/b", "c", "d"]);
    expect(parseModelNames("   ")).toEqual([]);
  });
});

describe("readServerForm", () => {
  test("a new llama.cpp server sends its address and no key", () => {
    expect(readServerForm(openServerForm(undefined), undefined)).toEqual({
      kind: "draft",
      draft: { service: "llama.cpp", baseUrl: LLAMA_CPP_ADDRESS, auth: { kind: "none" } }
    });
  });

  test("OpenRouter has a fixed address and needs a key and a model", () => {
    const blank = withServerService("openrouter", undefined);
    expect(readServerForm(blank, undefined)).toEqual({
      kind: "missing",
      missing: ["the key", "a model"]
    });
    expect(readServerForm({ ...blank, key: "sk-1", models: "x/y, x/y" }, undefined)).toEqual({
      kind: "draft",
      draft: {
        service: "openrouter",
        baseUrl: "https://openrouter.ai/api/v1",
        models: ["x/y"],
        auth: { kind: "bearer", apiKey: "sk-1" }
      }
    });
  });

  test("Custom needs an address and a model; its key is optional", () => {
    const blank = withServerService("custom", undefined);
    expect(readServerForm(blank, undefined)).toEqual({
      kind: "missing",
      missing: ["the address", "a model"]
    });
    expect(
      readServerForm({ ...blank, address: " http://10.0.0.2:8000/v1 ", models: "m" }, undefined)
    ).toEqual({
      kind: "draft",
      draft: {
        service: "custom",
        baseUrl: "http://10.0.0.2:8000/v1",
        models: ["m"],
        auth: { kind: "none" }
      }
    });
  });

  test("an edit keeps the saved key unless one is typed or the origin changes", () => {
    const editing = openServerForm(openrouter);
    expect(editing.models).toBe("openai/gpt-6-luna, anthropic/claude-haiku-5.5");
    expect(serverKeepsKey(editing, openrouter)).toBe(true);
    expect(readServerForm(editing, openrouter)).toEqual({
      kind: "draft",
      draft: {
        service: "openrouter",
        baseUrl: "https://openrouter.ai/api/v1",
        models: ["openai/gpt-6-luna", "anthropic/claude-haiku-5.5"],
        auth: { kind: "keep" }
      }
    });
    expect(readServerForm({ ...editing, key: "sk-new" }, openrouter)).toMatchObject({
      draft: { auth: { kind: "bearer", apiKey: "sk-new" } }
    });
    const custom = server({ service: "custom", baseUrl: "https://a.example/v1", auth: { kind: "bearer" } });
    const moved = { ...openServerForm(custom), address: "https://b.example/v1", models: "m" };
    expect(serverKeepsKey(moved, custom)).toBe(false);
    expect(readServerForm(moved, custom)).toMatchObject({ draft: { auth: { kind: "none" } } });
  });

  test("llama.cpp, which has no Key field, never sends another service's saved key", () => {
    const keyed = server({ service: "custom", baseUrl: LLAMA_CPP_ADDRESS, auth: { kind: "bearer" } });
    expect(readServerForm(withServerService("llama.cpp", keyed), keyed)).toMatchObject({
      draft: { service: "llama.cpp", auth: { kind: "none" } }
    });
  });

  test("switching the service of a saved server starts that service blank", () => {
    expect(withServerService("custom", openrouter)).toEqual(
      form({ service: "custom", address: "" })
    );
    expect(withServerService("openrouter", openrouter)).toEqual(openServerForm(openrouter));
  });
});

describe("serverFormWords", () => {
  test("hints before a check", () => {
    expect(serverFormWords(openServerForm(undefined), undefined)).toEqual({
      tone: "hint",
      text: "Arden reads the model list from the server."
    });
    expect(serverFormWords(withServerService("openrouter", undefined), undefined)).toEqual({
      tone: "hint",
      text: "Add the key and a model to check."
    });
    expect(serverFormWords(withServerService("custom", undefined), undefined)).toEqual({
      tone: "hint",
      text: "Add the address and a model to check."
    });
    expect(serverFormWords(form({ address: "" }), undefined)).toEqual({
      tone: "hint",
      text: "Add the address to check."
    });
    expect(serverFormWords(form({ check: { kind: "checking" } }), undefined)).toEqual({
      tone: "running",
      text: "Checking…"
    });
  });

  test("an edited server says why its skipped models are not offered", () => {
    const skipping = server({
      skipped: [
        { id: "tiny", reason: "window_too_small", window: 16_384 },
        { id: "base", reason: "no_tool_calls" }
      ]
    });
    expect(serverFormWords(openServerForm(skipping), skipping)).toEqual({
      tone: "hint",
      text: "tiny has a 16k window. base cannot call tools."
    });
  });

  test("a failed save says its failure", () => {
    const failure: ChatEndpointCheckFailure = { result: "key_refused", message: "401" };
    expect(
      serverFormWords(form({ check: { kind: "failed", failure, host: "openrouter.ai" } }), undefined)
    ).toEqual({ tone: "bad", text: "The service did not accept the key." });
    expect(
      serverFormWords(form({ check: { kind: "error", message: "No key is saved." } }), undefined)
    ).toEqual({ tone: "bad", text: "No key is saved." });
  });
});

describe("checkWords", () => {
  const cases: ReadonlyArray<[ChatEndpointCheck, string]> = [
    [
      { result: "works", host: "h", group: "llama.cpp", models: openrouter.models, skipped: [], ms: 9 },
      "Works. 2 models."
    ],
    [
      { result: "works", host: "h", group: "llama.cpp", models: openrouter.models.slice(0, 1), skipped: [], ms: 9 },
      "Works. 1 model."
    ],
    [{ result: "key_refused", message: "" }, "The service did not accept the key."],
    [{ result: "unreachable", message: "" }, "Arden could not reach 127.0.0.1:8080."],
    [{ result: "wrong_format", message: "" }, "The answer was not in the OpenAI chat format."],
    [
      { result: "address_refused", issue: "invalid", message: "" },
      "This is not a web address. Start it with http:// or https://."
    ],
    [
      { result: "address_refused", issue: "credentials", message: "" },
      "Take the name and password out of the address."
    ],
    [
      { result: "address_refused", issue: "fragment", message: "" },
      "Take the part after # out of the address."
    ],
    [
      { result: "address_refused", issue: "query", message: "" },
      "Take the part after ? out of the address."
    ],
    [
      { result: "address_refused", issue: "insecure", message: "" },
      "Arden sends a key only over https://, or to this Mac."
    ],
    [
      { result: "no_tool_calls", model: "gemma-4-E2B-it", message: "" },
      "gemma-4-E2B-it cannot call tools. Arden needs a model that can."
    ],
    [
      { result: "window_too_small", model: "gemma-4-E2B-it", window: 16_384, needed: 32_768, message: "" },
      "gemma-4-E2B-it has a 16k window. Arden needs 32k."
    ],
    [
      { result: "window_too_small", model: "m", window: 8_192, needed: 65_536, message: "" },
      "m has an 8k window. Arden needs 64k."
    ],
    [
      { result: "window_unknown", model: "m", message: "" },
      "The server does not report the window of m. Load the model, then check again."
    ],
    [
      { result: "model_missing", model: "m", message: "" },
      "The server does not have m. Check the name."
    ],
    [
      { result: "model_missing", model: null, message: "" },
      "The server lists no models. Load one, then check again."
    ],
    [
      { result: "model_taken", model: "m", message: "" },
      "m is already in Arden’s model list. A model can be on one server only."
    ]
  ];
  test.each(cases)("%o", (check, text) => {
    expect(checkWords(check, "127.0.0.1:8080").text).toBe(text);
  });
});

describe("serverDetail", () => {
  test("llama.cpp counts its models, singular and plural", () => {
    expect(serverDetail(server({}))).toBe("1 model on 127.0.0.1:8080.");
    expect(serverDetail(server({ models: openrouter.models }))).toBe("2 models on 127.0.0.1:8080.");
  });

  test("OpenRouter and Custom name their models", () => {
    expect(serverDetail(openrouter)).toBe(
      "openai/gpt-6-luna and anthropic/claude-haiku-5.5 on openrouter.ai."
    );
    expect(
      serverDetail(
        server({
          service: "custom",
          host: "10.0.0.2:8000",
          models: [
            { id: "a", contextWindow: 32_768, imageInput: false },
            { id: "b", contextWindow: 32_768, imageInput: false },
            { id: "c", contextWindow: 32_768, imageInput: false }
          ]
        })
      )
    ).toBe("a, b and c on 10.0.0.2:8000.");
  });

  test("models Arden cannot use are counted", () => {
    expect(
      serverDetail(
        server({
          models: openrouter.models,
          skipped: [{ id: "base", reason: "no_tool_calls" }]
        })
      )
    ).toBe("2 models on 127.0.0.1:8080. 1 cannot be used.");
  });
});
