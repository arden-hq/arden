import { describe, expect, test } from "bun:test";
import type { ChatModelEndpoint } from "@arden-hq/protocol/model-endpoints";
import {
  LLAMA_CPP_ADDRESS,
  openServerForm,
  parseModelNames,
  readServerForm,
  serverKeepsKey,
  withServerService
} from "@/features/settings/lib/modelServers";

const server = (patch: Partial<ChatModelEndpoint>): ChatModelEndpoint => ({
  kind: "chat",
  id: "s1",
  service: "llama.cpp",
  baseUrl: "http://127.0.0.1:8080/v1",
  host: "127.0.0.1:8080",
  group: "llama.cpp",
  capabilities: ["chat"],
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

describe("parseModelNames", () => {
  test("splits on commas, trims, drops blanks and repeats in first-seen order", () => {
    expect(parseModelNames(" a/b , c,, a/b ,  d ,")).toEqual(["a/b", "c", "d"]);
    expect(parseModelNames("   ")).toEqual([]);
  });
});

describe("readServerForm", () => {
  test("a new llama.cpp server sends its address and no key", () => {
    expect(readServerForm(openServerForm(undefined, "llama.cpp"), undefined)).toEqual({
      kind: "draft",
      draft: { service: "llama.cpp", baseUrl: LLAMA_CPP_ADDRESS, auth: { kind: "none" } }
    });
  });

  test("OpenAI, Anthropic, and Gemini have fixed addresses, need a key, and allow empty models for discovery", () => {
    const openAi = withServerService("openai", undefined);
    expect(readServerForm(openAi, undefined)).toEqual({ kind: "missing", missing: ["the key"] });
    expect(readServerForm({ ...openAi, key: "sk-1" }, undefined)).toEqual({
      kind: "draft",
      draft: {
        service: "openai",
        baseUrl: "https://api.openai.com/v1",
        models: [],
        auth: { kind: "bearer", apiKey: "sk-1" }
      }
    });
    const anthropic = withServerService("anthropic", undefined);
    expect(readServerForm({ ...anthropic, key: "sk-ant-1" }, undefined)).toEqual({
      kind: "draft",
      draft: {
        service: "anthropic",
        baseUrl: "https://api.anthropic.com/v1",
        models: [],
        auth: { kind: "bearer", apiKey: "sk-ant-1" }
      }
    });
    const gemini = withServerService("gemini", undefined);
    expect(readServerForm({ ...gemini, key: "AIza-1" }, undefined)).toEqual({
      kind: "draft",
      draft: {
        service: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        models: [],
        auth: { kind: "bearer", apiKey: "AIza-1" }
      }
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
    const keyless = server({ service: "custom", baseUrl: "https://a.example/v1", auth: { kind: "none" } });
    expect(serverKeepsKey(openServerForm(keyless), keyless)).toBe(false);
    expect(readServerForm(openServerForm(keyless), keyless)).toMatchObject({
      draft: { auth: { kind: "none" } }
    });
  });

  test("llama.cpp, which has no Key field, never sends another service's saved key", () => {
    const keyed = server({ service: "custom", baseUrl: LLAMA_CPP_ADDRESS, auth: { kind: "bearer" } });
    expect(readServerForm(withServerService("llama.cpp", keyed), keyed)).toMatchObject({
      draft: { service: "llama.cpp", auth: { kind: "none" } }
    });
    expect(
      readServerForm({ ...openServerForm(undefined, "llama.cpp"), key: "sk-typed" }, undefined)
    ).toMatchObject({
      draft: { service: "llama.cpp", auth: { kind: "none" } }
    });
  });
});
