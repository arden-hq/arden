import { describe, expect, test } from "bun:test";
import os from "node:os";
import { rendererPathOf } from "../electron/renderer-protocol.ts";

const { fakeShapedLike } = await import("../electron/key-proxy-swaps.cjs");
const { isLocalAddress, targetOf } = await import("../electron/key-proxy-targets.cjs");
const { redactRecord } = await import("../electron/browser-secret-redact.cjs");
const { findPayButton } = await import("../electron/browser-card-fill.cjs");

describe("Wave 1 security invariants", () => {
  test("fakeShapedLike terminates and differs for separator-only vault keys", () => {
    for (const key of ["--------", "........", "_-_-_-_-"]) {
      const fake = fakeShapedLike(key);
      expect(fake).toHaveLength(key.length);
      expect(fake).not.toBe(key);
    }
  });

  test("targetOf rejects trailing slashes, query-smuggled ports, password-only userinfo, and out-of-range ports", () => {
    expect(targetOf("example.com:8443/", 443)).toBeUndefined();
    expect(targetOf("example.com?foo:8080", 443)).toBeUndefined();
    expect(targetOf("example.com#foo:8080", 443)).toBeUndefined();
    expect(targetOf(":pass@example.com", 443)).toBeUndefined();
    expect(targetOf("example.com:0", 443)).toBeUndefined();
    expect(targetOf("example.com:70000", 443)).toBeUndefined();
    expect(targetOf("example.com:8443", 443)).toEqual({ host: "example.com", port: 8443 });
  });

  test("isLocalAddress blocks this machine's own network interface addresses", () => {
    const ownAddresses = Object.values(os.networkInterfaces())
      .flatMap((entries) => entries ?? [])
      .map((entry) => entry.address);
    expect(ownAddresses.length).toBeGreaterThan(0);
    for (const address of ownAddresses) expect(isLocalAddress(address)).toBe(true);
  });

  test("rendererPathOf returns undefined instead of throwing URIError on malformed percent-encoding", () => {
    expect(rendererPathOf("arden-app://renderer/%E0%A4%A")).toBeUndefined();
    expect(rendererPathOf("arden-app://renderer/index.html")).toBe("index.html");
  });

  test("redactRecord redacts secrets in object keys and preserves colliding siblings", () => {
    const first = "S3cr3tVal1!";
    const second = "S3cr3tVal2!";
    const result = redactRecord(
      { [first]: "first-val", [second]: "second-val", nested: { value: first } },
      [first, second]
    );
    expect(Object.prototype.hasOwnProperty.call(result, first)).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(result, second)).toBe(false);
    expect(result).toEqual({
      "[saved secret]": "first-val",
      "[saved secret] (2)": "second-val",
      nested: { value: "[saved secret]" }
    });
  });

  test("findPayButton throws when adapter focus fails or rejects instead of using stale focus", async () => {
    const tab = {
      id: "t1",
      ownership: "agent" as const,
      viewScale: 1,
      guest: null
    };
    const grant = {
      origin: "https://shop.example",
      cardId: "c1",
      title: "Shop",
      amount: "$10",
      expiresAt: Date.now() + 60_000,
      allowedFrames: new Set<string>(),
      place: undefined
    };
    const rejectingAdapter = {
      execute: () => Promise.reject(new Error("aborted"))
    };
    await expect(
      findPayButton({
        adapter: rejectingAdapter,
        tab,
        shop: "https://shop.example",
        grant,
        payRef: "@e1",
        signal: undefined
      })
    ).rejects.toThrow("Nothing was typed");

    const failingAdapter = {
      execute: () => Promise.resolve({ success: false, error: "timeout" })
    };
    await expect(
      findPayButton({
        adapter: failingAdapter,
        tab,
        shop: "https://shop.example",
        grant,
        payRef: "@e1",
        signal: undefined
      })
    ).rejects.toThrow("Nothing was typed");
  });
});
