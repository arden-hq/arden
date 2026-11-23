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

describe("the search and decision form keeps its key through the shared rule", () => {
  test("an edit of a saved endpoint sends keep", () => {
    const saved = {
      kind: "decision" as const,
      baseUrl: "https://openrouter.ai/api/v1",
      format: "openrouter-decisions" as const,
      model: "typesafe/jev-1.14",
      input: "text+image" as const,
      auth: { kind: "bearer" as const },
      dimensions: null,
      health: { state: "works" as const }
    };
    expect(draftOf(openForm("decision", saved), "decision", saved)).toEqual({
      baseUrl: "https://openrouter.ai/api/v1",
      format: "openrouter-decisions",
      model: "typesafe/jev-1.14",
      input: "text+image",
      auth: { kind: "keep" }
    });
  });
});
