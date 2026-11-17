// Run: bun test (from apps/desktop). The owner's look at a saved key or password in Settings
// (vault-host.cjs `showSaved`): Touch ID every time, the main window only, never the engine.
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const { createSiteSecrets } = await import("../electron/site-secrets.cjs");
const { createVaultHost } = await import("../electron/vault-host.cjs");
const { ipcContract } = await import("../electron/ipc-contract.cjs");
const { parseCredentialVaultRequest } = await import("../electron/credential-vault-broker.cjs");

const KEY = "tdk_Real1234567890abcdefXYZ";
const PASSWORD = "hunter2-correct-horse";
const SITE = "https://github.com";

async function hostWith(touch: { canPrompt?: boolean; answer?: "approve" | "deny" } = {}) {
  const documents = new Map<string, unknown>();
  const vault = {
    readDocument: async (target: { documentKey: string }) => documents.get(target.documentKey) ?? null,
    writeDocument: async (target: { documentKey: string }, value: unknown) => {
      documents.set(target.documentKey, structuredClone(value));
    }
  };
  const siteSecrets = createSiteSecrets({ vault });
  const prompted: string[] = [];
  const host = createVaultHost({
    vault,
    siteSecrets,
    tempDirectory: mkdtempSync(path.join(tmpdir(), "arden-vault-test-")),
    ...(touch.canPrompt === undefined && touch.answer === undefined
      ? {}
      : {
          touchId: {
            canPrompt: () => touch.canPrompt ?? true,
            prompt: async (reason: string) => {
              prompted.push(reason);
              if (touch.answer === "deny") throw new Error("cancelled");
            }
          }
        })
  });
  await host.keys.save({ name: "Todoist", value: KEY, addresses: ["api.todoist.com"] });
  await siteSecrets.save({ origin: SITE, name: "password", value: PASSWORD });
  return { host, prompted };
}

describe("showing a saved key or password to the owner", () => {
  test("shows it after Touch ID, asked every time", async () => {
    const { host, prompted } = await hostWith({ answer: "approve" });
    expect(await host.showSaved({ kind: "key", name: "Todoist" })).toEqual({ kind: "shown", value: KEY });
    expect(await host.showSaved({ kind: "password", origin: SITE, name: "password" })).toEqual({
      kind: "shown",
      value: PASSWORD
    });
    await host.showSaved({ kind: "key", name: "Todoist" });
    expect(prompted).toEqual(["show a saved key", "show a saved password", "show a saved key"]);
  });

  test("gives no value when Touch ID is cancelled, missing, or was never wired", async () => {
    const cancelled = await hostWith({ answer: "deny" });
    expect(await cancelled.host.showSaved({ kind: "key", name: "Todoist" })).toEqual({ kind: "cancelled" });
    const none = await hostWith({ canPrompt: false });
    expect(await none.host.showSaved({ kind: "key", name: "Todoist" })).toEqual({ kind: "no-touch-id" });
    expect(none.prompted).toEqual([]);
    const unwired = await hostWith();
    expect(await unwired.host.showSaved({ kind: "password", origin: SITE, name: "password" })).toEqual({
      kind: "no-touch-id"
    });
  });

  test("answers missing, without a prompt, for anything that is not one saved item", async () => {
    const { host, prompted } = await hostWith({ answer: "approve" });
    for (const request of [
      undefined,
      {},
      { kind: "card", name: "Todoist" },
      { kind: "key", name: "Nope" },
      { kind: "key" },
      { kind: "password", origin: "https://evil.example", name: "password" },
      { kind: "password", origin: SITE, name: "other" }
    ])
      expect(await host.showSaved(request)).toEqual({ kind: "missing" });
    expect(prompted).toEqual([]);
  });

  test("only the main window may ask, and the engine's broker has no such operation", () => {
    expect(ipcContract.vault.showSaved.trust).toBe("main-window");
    for (const operation of ["show_saved", "showSaved", "show_key", "read_key"])
      expect(
        parseCredentialVaultRequest({
          type: "credential_vault_request",
          requestId: "r1",
          operation,
          kind: "key",
          name: "Todoist"
        })?.kind
      ).not.toBe("request");
  });
});
