// Run: bun test (from apps/desktop). The saved site password store (electron/site-secrets.cjs).
import { plugin } from "bun";
import { describe, expect, test } from "bun:test";

// The store's std helpers come from a bundle the Electron build writes; the test uses the source.
plugin({
  name: "electron-vendor-std",
  setup(build) {
    build.onResolve({ filter: /\/vendor\/std\.cjs$/ }, () => ({
      path: Bun.resolveSync("@arden-hq/std/url", import.meta.dir)
    }));
  }
});
const { createSiteSecrets } = await import("../electron/site-secrets.cjs");

const TARGET_KEY = "site-secrets";

function memoryVault(initial: unknown = null) {
  let document: unknown = initial;
  return {
    readDocument: async (target: { documentKey: string }) => {
      expect(target.documentKey).toBe(TARGET_KEY);
      return document;
    },
    writeDocument: async (_target: unknown, value: unknown) => {
      document = structuredClone(value);
    },
    get document(): { version: number; secrets: Record<string, unknown>[] } {
      return document;
    }
  };
}

const GITHUB = "https://github.com";

describe("site secrets", () => {
  test("saves a user name with the password and lists it without the value", async () => {
    const vault = memoryVault();
    const secrets = createSiteSecrets({ vault });
    await secrets.save({ origin: GITHUB, name: "password", value: "hunter2", userName: " alex " });
    const [entry] = await secrets.list();
    expect(entry).toMatchObject({ origin: GITHUB, name: "password", userName: "alex" });
    expect(entry).not.toHaveProperty("value");
    expect(JSON.stringify(await secrets.list())).not.toContain("hunter2");
    expect(await secrets.resolve({ pageOrigin: `${GITHUB}/login`, name: "password" })).toBe(
      "hunter2"
    );
  });

  test("a record saved before user names loads, lists, fills and deletes", async () => {
    const vault = memoryVault({
      version: 1,
      secrets: [
        { origin: GITHUB, name: "password", value: "old", savedAt: "2026-11-01T00:00:00.000Z" }
      ]
    });
    const secrets = createSiteSecrets({ vault });
    expect(await secrets.list()).toEqual([
      { origin: GITHUB, name: "password", savedAt: "2026-11-01T00:00:00.000Z" }
    ]);
    expect(await secrets.values(GITHUB)).toEqual(["old"]);
    expect(await secrets.resolve({ pageOrigin: GITHUB, name: "password" })).toBe("old");
    expect(await secrets.remove({ origin: GITHUB, name: "password" })).toBe(true);
    expect(await secrets.list()).toEqual([]);
  });

  test("without a value, a change keeps the saved password, its time and its place", async () => {
    const vault = memoryVault();
    const secrets = createSiteSecrets({ vault });
    await secrets.save({ origin: GITHUB, name: "password", value: "first" });
    await secrets.save({ origin: "https://booking.com", name: "password", value: "b" });
    const before = vault.document.secrets[0]?.["savedAt"];
    await secrets.save({ origin: GITHUB, name: "password", userName: "alex" });
    expect(vault.document.secrets[0]).toEqual({
      origin: GITHUB,
      name: "password",
      value: "first",
      userName: "alex",
      savedAt: before
    });
    await secrets.save({ origin: GITHUB, name: "password", userName: "" });
    expect(vault.document.secrets[0]).not.toHaveProperty("userName");
  });

  test("a new value replaces the saved one; without a user name the saved one stays", async () => {
    const vault = memoryVault();
    const secrets = createSiteSecrets({ vault });
    await secrets.save({ origin: GITHUB, name: "password", value: "first", userName: "alex" });
    await secrets.save({ origin: GITHUB, name: "password", value: "second" });
    expect(await secrets.values(GITHUB)).toEqual(["second"]);
    expect((await secrets.list())[0]?.userName).toBe("alex");
  });

  test("refuses what is not valid", async () => {
    const secrets = createSiteSecrets({ vault: memoryVault() });
    await expect(
      secrets.save({ origin: "http://github.com", name: "password", value: "x" })
    ).rejects.toThrow("not valid");
    await expect(secrets.save({ origin: GITHUB, name: "password" })).rejects.toThrow(
      "no saved secret"
    );
    await expect(
      secrets.save({ origin: GITHUB, name: "password", value: "x", userName: "a\nb" })
    ).rejects.toThrow("user name");
    await expect(
      secrets.save({ origin: GITHUB, name: "password", value: "x", userName: 7 })
    ).rejects.toThrow("user name");
  });

  test("a stored user name that is not text makes the store unreadable, not silently wrong", async () => {
    const secrets = createSiteSecrets({
      vault: memoryVault({
        version: 1,
        secrets: [{ origin: GITHUB, name: "password", value: "x", userName: 5 }]
      })
    });
    await expect(secrets.list()).rejects.toThrow("could not be read");
  });

  test("a password added by hand never replaces a saved one; the agent's card still does", async () => {
    const vault = memoryVault();
    const secrets = createSiteSecrets({ vault });
    expect(
      await secrets.save({ origin: GITHUB, name: "password", value: "first", userName: "alex" })
    ).toBe("saved");
    expect(
      await secrets.save({
        origin: GITHUB,
        name: "password",
        value: "other",
        userName: "sam",
        onlyNew: true
      })
    ).toBe("exists");
    expect(await secrets.values(GITHUB)).toEqual(["first"]);
    expect((await secrets.list())[0]?.userName).toBe("alex");
    expect(
      await secrets.save({ origin: GITHUB, name: "otp", value: "123456", onlyNew: true })
    ).toBe("saved");
    // The card asking again (replace) has no onlyNew and replaces the value.
    expect(await secrets.save({ origin: GITHUB, name: "password", value: "second" })).toBe(
      "saved"
    );
    expect(await secrets.resolve({ pageOrigin: GITHUB, name: "password" })).toBe("second");
  });

  test("keeps at most 64; a full store still changes a saved one", async () => {
    const full = Array.from({ length: 64 }, (_, index) => ({
      origin: `https://site${index}.example.com`,
      name: "password",
      value: `v${index}`
    }));
    const vault = memoryVault({ version: 1, secrets: full });
    const secrets = createSiteSecrets({ vault });
    await expect(secrets.save({ origin: GITHUB, name: "password", value: "x" })).rejects.toThrow(
      "at most 64"
    );
    await secrets.save({ origin: "https://site3.example.com", name: "password", userName: "a" });
    await secrets.save({ origin: "https://site4.example.com", name: "password", value: "new" });
    expect(vault.document.secrets).toHaveLength(64);
    expect(vault.document.secrets[3]?.["userName"]).toBe("a");
    expect(vault.document.secrets[4]?.["value"]).toBe("new");
    const tooMany = memoryVault({ version: 1, secrets: [...full, full[0]] });
    await expect(createSiteSecrets({ vault: tooMany }).list()).rejects.toThrow("could not be read");
  });

  test("a value is 1 to 4,096 characters and a user name at most 256", async () => {
    const secrets = createSiteSecrets({ vault: memoryVault() });
    await secrets.save({ origin: GITHUB, name: "password", value: "v".repeat(4_096) });
    await expect(
      secrets.save({ origin: GITHUB, name: "password", value: "v".repeat(4_097) })
    ).rejects.toThrow("1 to 4096");
    await expect(secrets.save({ origin: GITHUB, name: "password", value: "" })).rejects.toThrow(
      "1 to 4096"
    );
    await secrets.save({ origin: GITHUB, name: "password", userName: "u".repeat(256) });
    expect((await secrets.list())[0]?.userName).toHaveLength(256);
    await expect(
      secrets.save({ origin: GITHUB, name: "password", userName: "u".repeat(257) })
    ).rejects.toThrow("user name");
  });
});
