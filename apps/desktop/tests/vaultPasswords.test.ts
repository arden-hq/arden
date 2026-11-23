import { describe, expect, test } from "bun:test";
import {
  editChanged,
  editRequest,
  PASSWORD_NAME,
  readAddForm,
  siteOriginOf
} from "@/features/settings/lib/vaultPasswords";

describe("siteOriginOf", () => {
  test("takes a host or an https address and keeps its origin", () => {
    expect(siteOriginOf("github.com")).toBe("https://github.com");
    expect(siteOriginOf("  github.com  ")).toBe("https://github.com");
    expect(siteOriginOf("https://github.com/login?next=1")).toBe("https://github.com");
    expect(siteOriginOf("HTTPS://GitHub.com")).toBe("https://github.com");
    expect(siteOriginOf("app.example.com:8443")).toBe("https://app.example.com:8443");
    expect(siteOriginOf("github.com.")).toBe("https://github.com");
    expect(siteOriginOf("https://github.com./login")).toBe("https://github.com");
    expect(siteOriginOf("https://github.com/login#step-2")).toBe("https://github.com");
  });

  test("refuses anything that is not https", () => {
    for (const typed of [
      "",
      "   ",
      "http://github.com",
      "ftp://github.com",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "https://user:pass@github.com",
      "git hub.com",
      "https://"
    ])
      expect(siteOriginOf(typed)).toBeUndefined();
  });
});

describe("readAddForm", () => {
  test("is ready with a site and a password; the user name is optional and trimmed", () => {
    expect(readAddForm({ site: "github.com", userName: " alex ", password: "pw" })).toEqual({
      kind: "ready",
      request: {
        origin: "https://github.com",
        name: PASSWORD_NAME,
        userName: "alex",
        value: "pw",
        onlyNew: true
      }
    });
    expect(readAddForm({ site: "github.com", userName: "", password: "pw" }).kind).toBe("ready");
  });
});

describe("edit", () => {
  const saved: SavedSiteSecret = { origin: "https://github.com", name: "password", userName: "a" };

  test("sends the password only when a new one was typed", () => {
    expect(editRequest(saved, { userName: "b ", password: "" })).toEqual({
      origin: "https://github.com",
      name: "password",
      userName: "b"
    });
    expect(editRequest(saved, { userName: "a", password: "new" })).toEqual({
      origin: "https://github.com",
      name: "password",
      userName: "a",
      value: "new"
    });
  });

  test("has something to save only after a change", () => {
    expect(editChanged(saved, { userName: "a", password: "" })).toBe(false);
    expect(editChanged(saved, { userName: " a ", password: "" })).toBe(false);
    expect(editChanged(saved, { userName: "", password: "" })).toBe(true);
    expect(editChanged(saved, { userName: "a", password: "x" })).toBe(true);
    expect(editChanged({ origin: saved.origin, name: "password" }, { userName: "", password: "" })).toBe(false);
  });
});
