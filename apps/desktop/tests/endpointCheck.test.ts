import { describe, expect, test } from "bun:test";
import { keyAuth } from "@/features/settings/lib/endpointCheck";
import { draftOf, openForm } from "@/features/settings/lib/endpointForm";

describe("keyAuth", () => {
  const savedKeyAt = "https://openrouter.ai/api/v1";
  test("a typed key goes as typed", () => {
    expect(keyAuth({ key: "sk", url: savedKeyAt, savedKeyAt })).toEqual({ kind: "bearer", apiKey: "sk" });
  });
  test("an empty field keeps the saved key at the same origin only", () => {
    expect(keyAuth({ key: "", url: "https://openrouter.ai/other", savedKeyAt })).toEqual({ kind: "keep" });
    expect(keyAuth({ key: "", url: "https://evil.example/v1", savedKeyAt })).toBeUndefined();
    expect(keyAuth({ key: "", url: savedKeyAt, savedKeyAt: undefined })).toBeUndefined();
  });
});

describe("the search endpoint form keeps its key through the shared rule", () => {
  test("an edit of a saved endpoint sends keep", () => {
    const saved = {
      kind: "search" as const,
      baseUrl: "https://openrouter.ai/api/v1",
      format: "openai-embeddings" as const,
      model: "openai/text-embedding-3-small",
      input: "text" as const,
      auth: { kind: "bearer" as const },
      health: { state: "works" as const }
    };
    expect(draftOf(openForm(saved), saved)).toEqual({
      source: "custom",
      baseUrl: "https://openrouter.ai/api/v1",
      format: "openai-embeddings",
      model: "openai/text-embedding-3-small",
      input: "text",
      auth: { kind: "keep" }
    });
  });
});
