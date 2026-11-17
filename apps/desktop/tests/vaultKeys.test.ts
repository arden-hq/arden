// Run: bun test (from apps/desktop). Saved keys: their rules (src/lib/vault/keyRules.ts), their
// store (electron/vault-keys.cjs), and what the engine's broker may ask (credential-vault-broker.cjs,
// vault-host.cjs).
import { plugin } from "bun";
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { addressCovers, readAddresses, variableOf } from "@/lib/vault/keyRules";

// The main process reads its helpers from bundles the Electron build writes; the test uses the source.
plugin({
  name: "electron-vendor",
  setup(build) {
    build.onResolve({ filter: /\/vendor\/std\.cjs$/ }, () => ({
      path: Bun.resolveSync("@arden-hq/std/url", import.meta.dir)
    }));
    build.onResolve({ filter: /\/vendor\/shared\.cjs$/ }, () => ({
      path: path.join(import.meta.dir, "../src/lib/vault/keyRules.ts")
    }));
  }
});
const { createVaultKeys } = await import("../electron/vault-keys.cjs");
const { createSiteSecrets } = await import("../electron/site-secrets.cjs");
const { createVaultHost } = await import("../electron/vault-host.cjs");
const { executeCredentialVaultRequest, parseCredentialVaultRequest } = await import(
  "../electron/credential-vault-broker.cjs"
);

const REAL = "tdk_Real1234567890abcdefXYZ";
const PASSWORD = "hunter2-correct-horse";

function memoryDocuments() {
  const documents = new Map<string, unknown>();
  return {
    readDocument: async (target: { documentKey: string }) => documents.get(target.documentKey) ?? null,
    writeDocument: async (target: { documentKey: string }, value: unknown) => {
      documents.set(target.documentKey, structuredClone(value));
    },
    documents
  };
}

describe("key rules", () => {
  test("a name gives the variable a command reads", () => {
    expect(["Todoist", "GitHub token", "Open AI", "Ünïcode Ünit", "1Password", "Stripe key"].map(variableOf)).toEqual([
      "TODOIST_API_KEY",
      "GITHUB_TOKEN",
      "OPEN_AI_API_KEY",
      "UNICODE_UNIT_API_KEY",
      "KEY_1PASSWORD_API_KEY",
      "STRIPE_KEY"
    ]);
  });

  test("Send only to reads hosts, ports and addresses, and refuses the rest", () => {
    expect(readAddresses("api.todoist.com, https://Todoist.com/app localhost:11434 todoist.com")).toEqual({
      kind: "ok",
      addresses: ["api.todoist.com", "todoist.com", "localhost:11434"]
    });
    expect(readAddresses("  ")).toEqual({ kind: "empty" });
    expect(readAddresses("ftp://files.example.com")).toEqual({ kind: "refused", entry: "ftp://files.example.com" });
    expect(readAddresses("user@example.com")).toEqual({ kind: "refused", entry: "user@example.com" });
    expect(readAddresses("example.com/?key=1")).toEqual({ kind: "refused", entry: "example.com/?key=1" });
  });

  test("an address covers its exact host, https on 443, its own port, and plain http only on this machine", () => {
    const at = (host: string, port: number, secure: boolean) => ({ host, port, secure });
    expect(addressCovers("api.todoist.com", at("api.todoist.com", 443, true))).toBe(true);
    expect(addressCovers("api.todoist.com", at("API.todoist.com.", 443, true))).toBe(true);
    expect(addressCovers("todoist.com", at("api.todoist.com", 443, true))).toBe(false);
    expect(addressCovers("api.todoist.com", at("api.todoist.com", 80, false))).toBe(false);
    expect(addressCovers("api.todoist.com", at("api.todoist.com", 8443, true))).toBe(false);
    expect(addressCovers("example.com:8080", at("example.com", 8080, false))).toBe(false);
    expect(addressCovers("localhost:11434", at("localhost", 11434, false))).toBe(true);
    expect(addressCovers("localhost:11434", at("localhost", 11435, false))).toBe(false);
    expect(addressCovers("[::1]:8080", at("[::1]", 8080, false))).toBe(true);
  });
});

describe("key store", () => {
  test("lists names, variables and addresses, never the value; adding never replaces", async () => {
    const vault = memoryDocuments();
    const keys = createVaultKeys({ vault, now: () => new Date("2026-11-17T10:00:00Z") });
    expect(await keys.save({ name: " Todoist ", value: REAL, addresses: ["api.todoist.com"], onlyNew: true })).toBe("saved");
    expect(await keys.list()).toEqual([
      { name: "Todoist", variable: "TODOIST_API_KEY", addresses: ["api.todoist.com"], savedAt: "2026-11-17T10:00:00.000Z" }
    ]);
    expect(await keys.save({ name: "todoist", value: "other-value-123", addresses: ["x.com"], onlyNew: true })).toBe("exists");
    expect(await keys.resolve(["Todoist"])).toEqual([
      { name: "Todoist", value: REAL, addresses: ["api.todoist.com"], savedAt: "2026-11-17T10:00:00.000Z" }
    ]);
  });

  test("an edit without a value keeps the key and changes the addresses", async () => {
    const vault = memoryDocuments();
    const keys = createVaultKeys({ vault });
    await keys.save({ name: "Todoist", value: REAL, addresses: ["api.todoist.com"] });
    await keys.save({ name: "Todoist", addresses: ["api.todoist.com", "todoist.com"] });
    expect(await keys.resolve(["Todoist"])).toMatchObject([
      { value: REAL, addresses: ["api.todoist.com", "todoist.com"] }
    ]);
    expect(await keys.remove("Todoist")).toBe(true);
    expect(await keys.list()).toEqual([]);
  });

  test("refuses a value that could break a header, a bad address, and an unreadable document", async () => {
    const vault = memoryDocuments();
    const keys = createVaultKeys({ vault });
    await expect(keys.save({ name: "A", value: "line\nbreak-1234", addresses: ["a.com"] })).rejects.toThrow();
    await expect(keys.save({ name: "A", value: "short", addresses: ["a.com"] })).rejects.toThrow();
    await expect(keys.save({ name: "A", value: REAL, addresses: ["https://a.com"] })).rejects.toThrow();
    await expect(keys.save({ name: "A", value: REAL, addresses: [] })).rejects.toThrow();
    vault.documents.set("vault-keys", { version: 1, keys: [{ name: "A", value: REAL }] });
    await expect(keys.list()).rejects.toThrow("Saved keys could not be read");
  });
});

describe("the engine's broker", () => {
  const request = (operation: Record<string, unknown>) => {
    const parsed = parseCredentialVaultRequest({ type: "credential_vault_request", requestId: "r1", ...operation });
    if (parsed?.kind !== "request") throw new Error("refused");
    return parsed.request;
  };

  const host = async () => {
    const vault = memoryDocuments();
    const siteSecrets = createSiteSecrets({ vault });
    const vaultHost = createVaultHost({
      vault,
      siteSecrets,
      tempDirectory: mkdtempSync(path.join(tmpdir(), "arden-vault-test-"))
    });
    await vaultHost.keys.save({ name: "Todoist", value: REAL, addresses: ["api.todoist.com"] });
    await siteSecrets.save({ origin: "https://github.com", name: "password", value: PASSWORD, userName: "alex" });
    const broker = vaultHost.brokerVault({
      readDocument: vault.readDocument,
      writeDocument: vault.writeDocument,
      clearDocument: async () => {},
      read: async () => null,
      write: async () => {},
      clear: async () => {},
      resolveClient: async () => null,
      readTransportSecrets: async () => null,
      writeTransportSecrets: async () => {},
      clearTransportSecrets: async () => {}
    });
    return { broker, vaultHost };
  };

  test("cannot read, write or clear the keys or passwords as documents", () => {
    for (const documentKey of ["vault-keys", "site-secrets"])
      for (const operation of ["read_document", "clear_document"])
        expect(
          parseCredentialVaultRequest({
            type: "credential_vault_request",
            requestId: "r1",
            operation,
            target: { documentKey, binding: `${documentKey}.v1` }
          })
        ).toEqual({ kind: "invalid", requestId: "r1" });
    expect(
      parseCredentialVaultRequest({
        type: "credential_vault_request",
        requestId: "r1",
        operation: "write_document",
        target: { documentKey: "vault-keys", binding: "vault-keys.v1" },
        value: { version: 1, keys: [] }
      })
    ).toEqual({ kind: "invalid", requestId: "r1" });
  });

  test("no Vault operation answers with a key's value or a password", async () => {
    const { broker, vaultHost } = await host();
    const listed = await executeCredentialVaultRequest(broker, request({ operation: "list_vault" }));
    expect(listed).toEqual({
      keys: [{ name: "Todoist", variable: "TODOIST_API_KEY", addresses: ["api.todoist.com"] }],
      passwords: [{ site: "https://github.com", name: "password", userName: "alex" }]
    });
    const environment = await executeCredentialVaultRequest(
      broker,
      request({ operation: "key_environment", runId: "run-1", names: ["Todoist", "Gone"], reach: "remote" })
    );
    expect(environment).toMatchObject({
      variables: { TODOIST_API_KEY: expect.stringMatching(/^[a-z]{3}_[A-Z][a-z]{3}[0-9]{10}[a-z]{6}[A-Z]{3}$/) },
      missing: ["Gone"],
      proxyUrl: expect.stringMatching(/^http:\/\/arden:[0-9a-f]{48}@127\.0\.0\.1:\d+$/)
    });
    expect(JSON.stringify(environment)).not.toContain(REAL);
    for (const answer of [listed, environment]) {
      expect(JSON.stringify(answer)).not.toContain(REAL);
      expect(JSON.stringify(answer)).not.toContain(PASSWORD);
    }
    const scrubbed = await executeCredentialVaultRequest(
      broker,
      request({ operation: "redact_text", text: `token ${REAL} and ${PASSWORD}` })
    );
    expect(scrubbed).toEqual({ text: "token [saved secret] and [saved secret]", redacted: true });
    vaultHost.close();
  });

  test("a vault without the Vault's operations refuses them", async () => {
    await expect(
      executeCredentialVaultRequest(
        {
          readDocument: async () => null,
          writeDocument: async () => {},
          clearDocument: async () => {},
          read: async () => null,
          write: async () => {},
          clear: async () => {},
          resolveClient: async () => null,
          readTransportSecrets: async () => null,
          writeTransportSecrets: async () => {},
          clearTransportSecrets: async () => {}
        },
        request({ operation: "list_vault" })
      )
    ).rejects.toThrow("The Vault is unavailable");
  });
});
