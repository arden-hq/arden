import { afterEach, describe, expect, test } from "bun:test";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const { createCredentialVault } = await import("../electron/credential-vault.cjs");

const PREFIX = Buffer.from("enc:v1:");
const tempDirs: string[] = [];

async function makeUserDataDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "arden-credential-vault-test-"));
  tempDirs.push(dir);
  return dir;
}

function makeFakeSafeStorage(options: { available?: boolean } = {}) {
  let available = options.available ?? true;
  return {
    setAvailable(next: boolean) {
      available = next;
    },
    isEncryptionAvailable() {
      return available;
    },
    encryptString(plainText: string): Buffer {
      const payload = Buffer.from(plainText, "utf8");
      const masked = Buffer.alloc(payload.length);
      for (let index = 0; index < payload.length; index += 1) {
        masked[index] = (payload[index] ?? 0) ^ 0x5a;
      }
      return Buffer.concat([PREFIX, masked]);
    },
    decryptString(encrypted: Buffer): string {
      if (!encrypted.subarray(0, PREFIX.length).equals(PREFIX)) {
        throw new Error("Invalid ciphertext");
      }
      const body = encrypted.subarray(PREFIX.length);
      const plain = Buffer.alloc(body.length);
      for (let index = 0; index < body.length; index += 1) {
        plain[index] = (body[index] ?? 0) ^ 0x5a;
      }
      return plain.toString("utf8");
    }
  };
}

function errorCodeOf(cause: unknown): unknown {
  return cause !== null && typeof cause === "object" && "code" in cause ? cause.code : undefined;
}

async function expectVaultErrorCode(promise: Promise<unknown>, expectedCode: string) {
  const failure = await promise.then(
    () => undefined,
    (cause: unknown) => cause
  );
  expect(failure).toBeInstanceOf(Error);
  expect(errorCodeOf(failure)).toBe(expectedCode);
}

function largeDocumentPayload(kilobytes: number, seed: string): { chunks: string[] } {
  const chunkBytes = 50 * 1_024;
  const count = Math.ceil((kilobytes * 1_024) / chunkBytes);
  return {
    chunks: Array.from({ length: count }, (_, index) =>
      `${seed}-${index}-`.padEnd(chunkBytes, "x")
    )
  };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe("sharded credential vault", () => {
  test("transparently migrates legacy credentials.bin into sharded encrypted files without data loss", async () => {
    const userDataPath = await makeUserDataDir();
    const safeStorage = makeFakeSafeStorage();
    const authDir = path.join(userDataPath, "auth");
    const legacyPath = path.join(authDir, "credentials.bin");

    const legacyState = {
      version: 1,
      oauth: [
        {
          target: { credentialKey: "preset:slack", binding: "preset:slack" },
          credentials: { tokens: { access_token: "xoxp-legacy-token" } }
        }
      ],
      clients: [
        {
          reference: {
            clientIdReference: "mcp.slack.client-id",
            clientSecretReference: "mcp.slack.client-secret"
          },
          client: { clientId: "slack-id-1", clientSecret: "slack-secret-1" }
        }
      ],
      transport: [
        {
          target: { secretKey: "transport:private", binding: "server:private" },
          secrets: { API_TOKEN: "transport-secret-value" }
        }
      ],
      documents: [
        {
          target: { documentKey: "google:accounts", binding: "google:v1" },
          value: { version: 1, accounts: [{ email: "alex@example.com" }] }
        }
      ]
    };

    await fs.mkdir(authDir, { recursive: true, mode: 0o700 });
    await fs.writeFile(legacyPath, safeStorage.encryptString(JSON.stringify(legacyState)), {
      mode: 0o600
    });

    const vault = createCredentialVault({ safeStorage, userDataPath });
    expect(
      await vault.readDocument({ documentKey: "google:accounts", binding: "google:v1" })
    ).toEqual({
      version: 1,
      accounts: [{ email: "alex@example.com" }]
    });

    await expect(fs.stat(legacyPath)).rejects.toThrow();

    const vaultDir = path.join(authDir, "vault");
    const shardNames = (await fs.readdir(vaultDir)).sort();
    expect(shardNames).toHaveLength(4);
    expect(shardNames.some((name) => name.startsWith("oauth-"))).toBe(true);
    expect(shardNames.some((name) => name.startsWith("clients-"))).toBe(true);
    expect(shardNames.some((name) => name.startsWith("transport-"))).toBe(true);
    expect(shardNames.some((name) => name.startsWith("documents-"))).toBe(true);

    for (const name of shardNames) {
      const content = await fs.readFile(path.join(vaultDir, name), "utf8");
      expect(content).not.toContain("xoxp-legacy-token");
      expect(content).not.toContain("slack-secret-1");
      expect(content).not.toContain("transport-secret-value");
      expect(content).not.toContain("alex@example.com");
    }

    const reopened = createCredentialVault({ safeStorage, userDataPath });
    expect(await reopened.read({ credentialKey: "preset:slack", binding: "preset:slack" })).toEqual(
      {
        tokens: { access_token: "xoxp-legacy-token" }
      }
    );
    expect(
      await reopened.resolveClient({
        clientIdReference: "mcp.slack.client-id",
        clientSecretReference: "mcp.slack.client-secret"
      })
    ).toEqual({ clientId: "slack-id-1", clientSecret: "slack-secret-1" });
    expect(
      await reopened.readTransportSecrets({
        secretKey: "transport:private",
        binding: "server:private"
      })
    ).toEqual({ API_TOKEN: "transport-secret-value" });
    expect(
      await reopened.readDocument({ documentKey: "google:accounts", binding: "google:v1" })
    ).toEqual({
      version: 1,
      accounts: [{ email: "alex@example.com" }]
    });
  });

  test("completes migration safely if credentials.bin still exists alongside partial shards", async () => {
    const userDataPath = await makeUserDataDir();
    const safeStorage = makeFakeSafeStorage();
    const authDir = path.join(userDataPath, "auth");
    const legacyPath = path.join(authDir, "credentials.bin");

    const legacyState = {
      version: 1,
      oauth: [],
      clients: [],
      transport: [],
      documents: [
        { target: { documentKey: "doc:one", binding: "b1" }, value: { v: 1 } },
        { target: { documentKey: "doc:two", binding: "b2" }, value: { v: 2 } }
      ]
    };

    const preMigrated = createCredentialVault({ safeStorage, userDataPath });
    await preMigrated.writeDocument({ documentKey: "doc:one", binding: "b1" }, { v: 1 });

    await fs.writeFile(legacyPath, safeStorage.encryptString(JSON.stringify(legacyState)), {
      mode: 0o600
    });

    const restarted = createCredentialVault({ safeStorage, userDataPath });
    expect(await restarted.readDocument({ documentKey: "doc:one", binding: "b1" })).toEqual({
      v: 1
    });
    expect(await restarted.readDocument({ documentKey: "doc:two", binding: "b2" })).toEqual({
      v: 2
    });
    await expect(fs.stat(legacyPath)).rejects.toThrow();
  });

  test("stores over 600 KiB across multiple documents while enforcing per-document and total guards", async () => {
    const userDataPath = await makeUserDataDir();
    const safeStorage = makeFakeSafeStorage();
    const vault = createCredentialVault({ safeStorage, userDataPath });

    const payloads = [
      { key: "doc:alpha", binding: "v1", value: largeDocumentPayload(200, "alpha") },
      { key: "doc:beta", binding: "v1", value: largeDocumentPayload(200, "beta") },
      { key: "doc:gamma", binding: "v1", value: largeDocumentPayload(200, "gamma") },
      { key: "doc:delta", binding: "v1", value: largeDocumentPayload(200, "delta") }
    ];

    let totalPlaintextBytes = 0;
    for (const entry of payloads) {
      totalPlaintextBytes += Buffer.byteLength(JSON.stringify(entry.value), "utf8");
      await vault.writeDocument({ documentKey: entry.key, binding: entry.binding }, entry.value);
    }
    expect(totalPlaintextBytes).toBeGreaterThan(750 * 1_024);

    const reopened = createCredentialVault({ safeStorage, userDataPath });
    for (const entry of payloads) {
      expect(
        await reopened.readDocument({ documentKey: entry.key, binding: entry.binding })
      ).toEqual(entry.value);
    }

    const oversizedSingleDocument = largeDocumentPayload(550, "too-big");
    await expectVaultErrorCode(
      reopened.writeDocument({ documentKey: "doc:oversized", binding: "v1" }, oversizedSingleDocument),
      "invalid"
    );
    expect(
      await reopened.readDocument({ documentKey: "doc:alpha", binding: "v1" })
    ).toEqual(payloads[0]?.value);

    const vaultDir = path.join(userDataPath, "auth", "vault");
    const dummyPaths: string[] = [];
    for (let index = 0; index < 64; index += 1) {
      const digest = crypto.createHash("sha256").update(`dummy-${index}`).digest("hex");
      const filePath = path.join(vaultDir, `documents-${digest}.bin`);
      await fs.writeFile(filePath, Buffer.alloc(0));
      await fs.truncate(filePath, 512 * 1_024);
      dummyPaths.push(filePath);
    }

    await expectVaultErrorCode(
      reopened.writeDocument({ documentKey: "doc:over-total", binding: "v1" }, { ok: true }),
      "invalid"
    );

    for (const filePath of dummyPaths) {
      await fs.rm(filePath, { force: true });
    }
    await reopened.writeDocument({ documentKey: "doc:over-total", binding: "v1" }, { ok: true });
    expect(
      await reopened.readDocument({ documentKey: "doc:over-total", binding: "v1" })
    ).toEqual({ ok: true });
  });

  test("handles corrupt legacy files, corrupt/swapped shards, binding mismatches, and unavailable safeStorage", async () => {
    const userDataPath = await makeUserDataDir();
    const safeStorage = makeFakeSafeStorage();
    const authDir = path.join(userDataPath, "auth");
    const legacyPath = path.join(authDir, "credentials.bin");

    await fs.mkdir(authDir, { recursive: true, mode: 0o700 });
    await fs.writeFile(legacyPath, Buffer.from("not-valid-ciphertext"), { mode: 0o600 });

    const legacyVault = createCredentialVault({ safeStorage, userDataPath });
    await expectVaultErrorCode(
      legacyVault.readDocument({ documentKey: "doc:any", binding: "v1" }),
      "corrupt"
    );
    expect((await fs.stat(legacyPath)).isFile()).toBe(true);

    await fs.rm(legacyPath, { force: true });

    const vault = createCredentialVault({ safeStorage, userDataPath });
    await vault.writeDocument({ documentKey: "doc:good", binding: "b-good" }, { healthy: true });
    await vault.writeDocument({ documentKey: "doc:bad", binding: "b-bad" }, { doomed: true });
    await vault.writeDocument({ documentKey: "doc:swap", binding: "b-swap" }, { swapped: true });

    await expectVaultErrorCode(
      vault.readDocument({ documentKey: "doc:good", binding: "wrong-binding" }),
      "identity"
    );
    await expectVaultErrorCode(
      vault.writeDocument({ documentKey: "doc:good", binding: "wrong-binding" }, { x: 1 }),
      "identity"
    );
    await expectVaultErrorCode(
      vault.clearDocument({ documentKey: "doc:good", binding: "wrong-binding" }),
      "identity"
    );

    const vaultDir = path.join(authDir, "vault");
    const shardPathFor = (key: string) => {
      const digest = crypto.createHash("sha256").update(`documents\0${key}`, "utf8").digest("hex");
      return path.join(vaultDir, `documents-${digest}.bin`);
    };

    await fs.writeFile(shardPathFor("doc:bad"), Buffer.from("corrupted-bytes"), { mode: 0o600 });
    await expectVaultErrorCode(
      vault.readDocument({ documentKey: "doc:bad", binding: "b-bad" }),
      "corrupt"
    );
    await expectVaultErrorCode(
      vault.writeDocument({ documentKey: "doc:bad", binding: "b-bad" }, { overwrite: true }),
      "corrupt"
    );
    await expectVaultErrorCode(
      vault.clearDocument({ documentKey: "doc:bad", binding: "b-bad" }),
      "corrupt"
    );

    await fs.copyFile(shardPathFor("doc:good"), shardPathFor("doc:swap"));
    await expectVaultErrorCode(
      vault.readDocument({ documentKey: "doc:swap", binding: "b-swap" }),
      "corrupt"
    );

    expect(
      await vault.readDocument({ documentKey: "doc:good", binding: "b-good" })
    ).toEqual({ healthy: true });

    safeStorage.setAvailable(false);
    await expectVaultErrorCode(
      vault.readDocument({ documentKey: "doc:good", binding: "b-good" }),
      "unavailable"
    );
    await expectVaultErrorCode(
      vault.writeDocument({ documentKey: "doc:good", binding: "b-good" }, { healthy: false }),
      "unavailable"
    );
  });

  test("supports idempotent overwrite and delete across all vault namespaces", async () => {
    const userDataPath = await makeUserDataDir();
    const safeStorage = makeFakeSafeStorage();
    const vault = createCredentialVault({ safeStorage, userDataPath });
    const vaultDir = path.join(userDataPath, "auth", "vault");

    const oauthTarget = { credentialKey: "preset:linear", binding: "preset:linear" };
    const clientRef = {
      clientIdReference: "mcp.github.client-id",
      clientSecretReference: "mcp.github.client-secret"
    };
    const transportTarget = { secretKey: "transport:local", binding: "server:local" };
    const docTarget = { documentKey: "vault-keys", binding: "vault-keys.v1" };

    await vault.clear(oauthTarget);
    await vault.clearClient(clientRef);
    await vault.clearTransportSecrets(transportTarget);
    await vault.clearDocument(docTarget);

    await vault.write(oauthTarget, { tokens: { access_token: "v1" } });
    await vault.write(oauthTarget, { tokens: { access_token: "v2" } });
    expect(await vault.read(oauthTarget)).toEqual({ tokens: { access_token: "v2" } });

    await vault.setClient(clientRef, { clientId: "id-1", clientSecret: "sec-1" });
    await vault.setClient(clientRef, { clientId: "id-2", clientSecret: "sec-2" });
    expect(await vault.resolveClient(clientRef)).toEqual({
      clientId: "id-2",
      clientSecret: "sec-2"
    });

    await vault.writeTransportSecrets(transportTarget, { KEY: "first" });
    await vault.writeTransportSecrets(transportTarget, { KEY: "second" });
    expect(await vault.readTransportSecrets(transportTarget)).toEqual({ KEY: "second" });

    await vault.writeDocument(docTarget, { version: 1, keys: ["a"] });
    await vault.writeDocument(docTarget, { version: 1, keys: ["a", "b"] });
    expect(await vault.readDocument(docTarget)).toEqual({ version: 1, keys: ["a", "b"] });

    expect(await fs.readdir(vaultDir)).toHaveLength(4);

    await vault.clear(oauthTarget);
    await vault.clear(oauthTarget);
    expect(await vault.read(oauthTarget)).toBeNull();

    await vault.clearClient(clientRef);
    await vault.clearClient(clientRef);
    expect(await vault.resolveClient(clientRef)).toBeNull();

    await vault.clearTransportSecrets(transportTarget);
    await vault.clearTransportSecrets(transportTarget);
    expect(await vault.readTransportSecrets(transportTarget)).toBeNull();

    await vault.clearDocument(docTarget);
    await vault.clearDocument(docTarget);
    expect(await vault.readDocument(docTarget)).toBeNull();

    expect(await fs.readdir(vaultDir)).toEqual([]);

    const reboundTarget = { documentKey: "vault-keys", binding: "vault-keys.v2" };
    await vault.writeDocument(reboundTarget, { version: 2, keys: [] });
    expect(await vault.readDocument(reboundTarget)).toEqual({ version: 2, keys: [] });
  });
});
