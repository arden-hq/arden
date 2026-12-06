import { describe, expect, test } from "bun:test";

const { createSiteSecrets } = await import("../electron/site-secrets.cjs");

const TARGET_KEY = "site-secrets";

interface SecretsDocument {
  version: number;
  secrets: Record<string, unknown>[];
}

function memoryVault(initial: SecretsDocument | null = null) {
  let document: SecretsDocument | null = initial;
  return {
    readDocument: async (target: { documentKey: string }) => {
      expect(target.documentKey).toBe(TARGET_KEY);
      return document;
    },
    writeDocument: async (_target: unknown, value: SecretsDocument) => {
      document = structuredClone(value);
    },
    get document(): SecretsDocument {
      if (document === null) throw new Error("nothing was saved");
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
    expect(await secrets.resolveEntry({ pageOrigin: `${GITHUB}/login`, name: "password" })).toEqual(
      { value: "hunter2", userName: "alex" }
    );
    expect(
      await secrets.resolveEntry({ pageOrigin: "https://other.example/login", name: "password" })
    ).toBeUndefined();
    await secrets.save({ origin: GITHUB, name: "otp", value: "123456" });
    expect(await secrets.resolveEntry({ pageOrigin: GITHUB, name: "otp" })).toEqual({
      value: "123456"
    });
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

  test("refuses what is not valid", async () => {
    const secrets = createSiteSecrets({ vault: memoryVault() });
    await expect(
      secrets.save({ origin: "http://github.com", name: "password", value: "x" })
    ).rejects.toThrow();
    await expect(secrets.save({ origin: GITHUB, name: "password" })).rejects.toThrow();
    await expect(
      secrets.save({ origin: GITHUB, name: "password", value: "x", userName: "a\nb" })
    ).rejects.toThrow();
    await expect(
      secrets.save({ origin: GITHUB, name: "password", value: "x", userName: 7 })
    ).rejects.toThrow();
    await expect(
      secrets.save({ origin: GITHUB, name: "password", value: "v".repeat(4_097) })
    ).rejects.toThrow();
    expect(await secrets.list()).toEqual([]);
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
    expect(await secrets.save({ origin: GITHUB, name: "password", value: "second" })).toBe(
      "saved"
    );
    expect(await secrets.resolve({ pageOrigin: GITHUB, name: "password" })).toBe("second");
    expect((await secrets.list())[0]?.userName).toBe("alex");
  });

  test("keeps at most 64; a full store still changes a saved one", async () => {
    const full = Array.from({ length: 64 }, (_, index) => ({
      origin: `https://site${index}.example.com`,
      name: "password",
      value: `v${index}`
    }));
    const vault = memoryVault({ version: 1, secrets: full });
    const secrets = createSiteSecrets({ vault });
    await expect(
      secrets.save({ origin: GITHUB, name: "password", value: "x" })
    ).rejects.toThrow();
    expect(await secrets.resolve({ pageOrigin: GITHUB, name: "password" })).toBeUndefined();
    await secrets.save({ origin: "https://site3.example.com", name: "password", userName: "a" });
    await secrets.save({ origin: "https://site4.example.com", name: "password", value: "new" });
    expect(vault.document.secrets).toHaveLength(64);
    expect(vault.document.secrets[3]?.["userName"]).toBe("a");
    expect(vault.document.secrets[4]?.["value"]).toBe("new");
    const tooMany = memoryVault({ version: 1, secrets: [...full, ...full.slice(0, 1)] });
    await expect(createSiteSecrets({ vault: tooMany }).list()).rejects.toThrow();
  });

  test("caches parsed secrets in memory across reads and invalidates on save and remove", async () => {
    let reads = 0;
    let document: unknown = {
      version: 1,
      secrets: [{ origin: GITHUB, name: "password", value: "cached-pass" }]
    };
    const secrets = createSiteSecrets({
      vault: {
        readDocument: async () => {
          reads += 1;
          return document;
        },
        writeDocument: async (_target: unknown, value: unknown) => {
          document = structuredClone(value);
        }
      }
    });

    expect(await secrets.values(GITHUB)).toEqual(["cached-pass"]);
    expect(await secrets.names(GITHUB)).toEqual(["password"]);
    expect(await secrets.resolve({ pageOrigin: GITHUB, name: "password" })).toBe("cached-pass");
    expect(await secrets.list()).toHaveLength(1);
    expect(reads).toBe(1);

    await secrets.save({ origin: GITHUB, name: "otp", value: "999999" });
    expect(await secrets.values(GITHUB)).toEqual(["cached-pass", "999999"]);
    expect(reads).toBe(1);

    expect(await secrets.remove({ origin: GITHUB, name: "otp" })).toBe(true);
    expect(await secrets.values(GITHUB)).toEqual(["cached-pass"]);
    expect(reads).toBe(1);
  });
});
