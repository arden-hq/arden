import { describe, expect, test } from "bun:test";
import { keyAuth } from "@/lib/models/endpointCheck";

describe("keyAuth", () => {
  const savedKeyAt = "https://openrouter.ai/api/v1";
  test("a typed key goes as typed", () => {
    expect(keyAuth({ key: "sk", url: savedKeyAt, savedKeyAt })).toEqual({
      kind: "bearer",
      apiKey: "sk"
    });
  });
  test("an empty field keeps the saved key at the same origin only", () => {
    expect(keyAuth({ key: "", url: "https://openrouter.ai/other", savedKeyAt })).toEqual({
      kind: "keep"
    });
    expect(keyAuth({ key: "", url: "https://evil.example/v1", savedKeyAt })).toBeUndefined();
    expect(keyAuth({ key: "", url: savedKeyAt, savedKeyAt: undefined })).toBeUndefined();
  });
});
