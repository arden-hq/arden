import { describe, expect, it } from "bun:test";
import { ApiError } from "@/api/core";
import { createServerEventParser, ServerStreamFailureError } from "@/api/serverEventParser";
import { wikiRevisionConflict } from "@/api/wiki";
import { userErrorText } from "@/lib/format/userErrorText";

describe("ApiError formatting", () => {
  it("never exposes an empty JSON object, raw JSON text, or HTML as the user message", () => {
    const emptyJson = new ApiError({ status: 422, data: {}, text: "{}" });
    expect(emptyJson.message).toBe("HTTP 422");
    expect(userErrorText(emptyJson)).not.toContain("{}");

    const rawText = new ApiError({ status: 409, data: null, text: '{"error":"conflict"}' });
    expect(rawText.message).toBe("HTTP 409");

    const html = new ApiError({ status: 502, data: null, text: "<!DOCTYPE html><html>Bad</html>" });
    expect(html.message).toBe("HTTP 502");

    const bracketed = new ApiError({ status: 409, data: null, text: "[sync] lock busy" });
    expect(bracketed.message).toBe("[sync] lock busy");
  });

  it("extracts detail strings, nested detail messages, and rejects blank strings", () => {
    expect(
      new ApiError({
        status: 422,
        data: { detail: "Model openai-codex/gpt-6.1-terra is not available" },
        text: '{"detail":"Model openai-codex/gpt-6.1-terra is not available"}'
      }).message
    ).toBe("Model openai-codex/gpt-6.1-terra is not available");

    expect(
      new ApiError({
        status: 409,
        data: { detail: { error: "page_revision_conflict", message: "The page changed." } },
        text: '{"detail":{"error":"page_revision_conflict","message":"The page changed."}}'
      }).message
    ).toBe("The page changed.");

    expect(
      new ApiError({
        status: 422,
        data: { detail: "   " },
        text: '{"detail":"   "}'
      }).message
    ).toBe("HTTP 422");
  });

  it("parses wiki revision conflicts with the current page union shape", () => {
    const error = new ApiError({
      status: 409,
      data: {
        detail: {
          error: "page_revision_conflict",
          message: "The page changed.",
          current: {
            kind: "page",
            version: "v2",
            content: "updated body"
          }
        }
      }
    });
    expect(wikiRevisionConflict(error)).toEqual({
      error: "page_revision_conflict",
      message: "The page changed.",
      current: {
        kind: "page",
        version: "v2",
        content: "updated body"
      }
    });
  });

  it("maps SSE decoder errors with colons to friendly copy and raises retryable stream failure", () => {
    expect(
      userErrorText(new Error("Invalid server event: effect/httpapi/stream/failure has no type"))
    ).toBe("Couldn’t read the reply. Try again.");

    const parser = createServerEventParser({ onUnknownEvent: () => {} });
    const bytes = new TextEncoder().encode(
      'event: effect/httpapi/stream/failure\ndata: {"_tag":"Fail"}\n\n'
    );
    expect(() => parser.push(bytes)).toThrow(ServerStreamFailureError);
  });
});
