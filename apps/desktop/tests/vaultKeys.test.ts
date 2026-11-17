// Run: bun test (from apps/desktop). Saved keys: their store (electron/vault-keys.cjs), and what
// the engine's broker may ask (credential-vault-broker.cjs, vault-host.cjs).
import { useVendorSource } from "./electronVendor";
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

useVendorSource();
const { createVaultKeys } = await import("../electron/vault-keys.cjs");
const { createSiteSecrets } = await import("../electron/site-secrets.cjs");
const { createVaultHost } = await import("../electron/vault-host.cjs");
const { executeCredentialVaultRequest, parseCredentialVaultRequest } = await import(
  "../electron/credential-vault-broker.cjs"
);

const REAL = "tdk_Real1234567890abcdefXYZ";
const PASSWORD = "hunter2-correct-horse";
const GONE_ID = "f".repeat(24);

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

describe("key store", () => {
  test("lists names, variables and addresses, never the value; adding never replaces", async () => {
    const vault = memoryDocuments();
    const ids = ["0123456789abcdef01234567", "fedcba9876543210fedcba98"];
    const keys = createVaultKeys({ vault, now: () => new Date("2026-11-17T10:00:00Z"), newId: () => ids.shift() ?? "" });
    expect(await keys.save({ name: " Todoist ", value: REAL, addresses: ["api.todoist.com"], onlyNew: true })).toBe("saved");
    expect(await keys.list()).toEqual([
      { id: "0123456789abcdef01234567", name: "Todoist", variable: "TODOIST_API_KEY", addresses: ["api.todoist.com"], savedAt: "2026-11-17T10:00:00.000Z" }
    ]);
    expect(await keys.save({ name: "todoist", value: "other-value-123", addresses: ["x.com"], onlyNew: true })).toBe("exists");
    expect(await keys.resolve(["0123456789abcdef01234567"])).toEqual([
      { id: "0123456789abcdef01234567", name: "Todoist", value: REAL, addresses: ["api.todoist.com"], savedAt: "2026-11-17T10:00:00.000Z" }
    ]);
    // Deleted and added again under the same name, it is another key: a rule about the old id does not cover it.
    await keys.remove("Todoist");
    await keys.save({ name: "Todoist", value: REAL, addresses: ["api.todoist.com"], onlyNew: true });
    expect((await keys.list())[0]?.id).toBe("fedcba9876543210fedcba98");
  });

  test("an edit without a value keeps the key and changes the addresses", async () => {
    const vault = memoryDocuments();
    const keys = createVaultKeys({ vault });
    await keys.save({ name: "Todoist", value: REAL, addresses: ["api.todoist.com"] });
    const [before] = await keys.list();
    await keys.save({ name: "Todoist", addresses: ["api.todoist.com", "todoist.com"] });
    expect(await keys.resolve([before?.id ?? ""])).toMatchObject([
      { id: before?.id, value: REAL, addresses: ["api.todoist.com", "todoist.com"] }
    ]);
    expect(await keys.remove("Todoist")).toBe(true);
    expect(await keys.list()).toEqual([]);
  });

  test("a key from a chat card goes to at most 3 addresses of at most 80 characters", async () => {
    const keys = createVaultKeys({ vault: memoryDocuments() });
    await expect(
      keys.save({ name: "A", value: REAL, addresses: ["a.com", "b.com", "c.com", "d.com"], fromCard: true })
    ).rejects.toThrow("at most 3 short addresses");
    await expect(
      keys.save({ name: "A", value: REAL, addresses: [`${"a".repeat(40)}.${"b".repeat(40)}.com`], fromCard: true })
    ).rejects.toThrow("at most 3 short addresses");
    expect(await keys.save({ name: "A", value: REAL, addresses: ["a.com", "b.com", "c.com", "d.com"] })).toBe("saved");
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
    return { broker, vaultHost, siteSecrets };
  };

  test("asks for a run's keys by id only, never by name", () => {
    for (const operation of [
      { ids: ["Todoist"] },
      { names: ["Todoist"] },
      { ids: [GONE_ID], names: ["Todoist"] }
    ])
      expect(
        parseCredentialVaultRequest({
          type: "credential_vault_request",
          requestId: "r1",
          operation: "key_environment",
          runId: "run-1",
          reach: "all",
          ...operation
        })
      ).toEqual({ kind: "invalid", requestId: "r1" });
  });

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
    const { broker, vaultHost, siteSecrets } = await host();
    const listed = await executeCredentialVaultRequest(broker, request({ operation: "list_vault" }));
    const todoistId = (await vaultHost.keys.list())[0]?.id ?? "";
    expect(listed).toEqual({
      keys: [{ id: expect.stringMatching(/^[0-9a-f]{24}$/), name: "Todoist", variable: "TODOIST_API_KEY", addresses: ["api.todoist.com"] }],
      passwords: [{ site: "https://github.com", name: "password", userName: "alex" }],
      contacts: [],
      cards: []
    });
    const environment = await executeCredentialVaultRequest(
      broker,
      request({ operation: "key_environment", runId: "run-1", ids: [todoistId, GONE_ID], reach: "remote" })
    );
    expect(environment).toMatchObject({
      variables: { TODOIST_API_KEY: expect.stringMatching(/^[a-z]{3}_[A-Z][a-z]{3}[0-9]{10}[a-z]{6}[A-Z]{3}$/) },
      missing: [GONE_ID],
      proxyUrl: expect.stringMatching(/^http:\/\/arden:[0-9a-f]{48}@127\.0\.0\.1:\d+$/)
    });
    expect(JSON.stringify(environment)).not.toContain(REAL);
    for (const answer of [listed, environment]) {
      expect(JSON.stringify(answer)).not.toContain(REAL);
      expect(JSON.stringify(answer)).not.toContain(PASSWORD);
    }
    const scrubbed = await executeCredentialVaultRequest(
      broker,
      request({ operation: "find_secrets", text: `token ${REAL} and ${PASSWORD}` })
    );
    // Keys only: a saved password is never looked for, so printed guesses cannot test it.
    const start = "token ".length;
    expect(scrubbed).toEqual({ ranges: [[start, start + REAL.length]] });
    // A value shorter than 8 characters (a PIN) is never looked for: the scrub cannot be used to guess it.
    await siteSecrets.save({ origin: "https://bank.example", name: "pin", value: "4821" });
    expect(
      await executeCredentialVaultRequest(broker, request({ operation: "find_secrets", text: "pin 4821" }))
    ).toEqual({ ranges: [] });
    expect(
      await executeCredentialVaultRequest(broker, request({ operation: "end_key_session", runId: "run-1" }))
    ).toEqual({ ended: true });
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
