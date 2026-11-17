// Run: bun test (from apps/desktop). The pure parts of Settings → Vault → Passwords.
import { describe, expect, test } from "bun:test";
import {
  alreadySaved,
  deleteLabel,
  editChanged,
  editRequest,
  PASSWORD_NAME,
  readAddForm,
  secretNameShown,
  siteLabel,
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

test("siteLabel shows the host", () => {
  expect(siteLabel("https://github.com")).toBe("github.com");
  expect(siteLabel("https://app.example.com:8443")).toBe("app.example.com:8443");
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

  test("waits for the missing fields and refuses an http site", () => {
    expect(readAddForm({ site: "", userName: "", password: "pw" }).kind).toBe("incomplete");
    expect(readAddForm({ site: "github.com", userName: "", password: "" }).kind).toBe(
      "incomplete"
    );
    expect(readAddForm({ site: "http://github.com", userName: "", password: "" }).kind).toBe(
      "site_refused"
    );
    expect(readAddForm({ site: "http://github.com", userName: "", password: "pw" }).kind).toBe(
      "site_refused"
    );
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

describe("names", () => {
  const github = { origin: "https://github.com" };
  test("only a secret not called password shows its name", () => {
    expect(secretNameShown({ ...github, name: "password" })).toBeUndefined();
    expect(secretNameShown({ ...github, name: "otp" })).toBe("otp");
  });
  test("the delete confirm names the site, or the secret on it", () => {
    expect(deleteLabel({ ...github, name: "password" })).toBe("Delete “github.com”");
    expect(deleteLabel({ ...github, name: "otp" })).toBe("Delete “otp” on github.com");
  });
  test("an add for a site that has one says so with the host", () => {
    expect(alreadySaved("https://github.com")).toBe(
      "github.com already has a saved password. Open it to change it."
    );
  });
});
