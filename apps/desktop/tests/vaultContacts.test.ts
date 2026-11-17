// Run: bun test (from apps/desktop). Contact details: their store (electron/vault-contacts.cjs),
// what the engine's broker lists, and what the Vault dialog accepts (domain/vault/vaultContacts).
import { useVendorSource } from "./electronVendor";
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { contactForm, contactSub, readContactForm } from "@/domain/vault/vaultContacts";

useVendorSource();
const { createVaultContacts } = await import("../electron/vault-contacts.cjs");
const { createSiteSecrets } = await import("../electron/site-secrets.cjs");
const { createVaultHost } = await import("../electron/vault-host.cjs");
const { executeCredentialVaultRequest, parseCredentialVaultRequest } = await import(
  "../electron/credential-vault-broker.cjs"
);

const ALEX = {
  name: "Alex Morgan",
  email: "alex@example.com",
  phone: "+44 20 7946 0958",
  addressLine1: "12 Marsh Lane",
  addressLine2: "Flat 2",
  city: "Bristol",
  postalCode: "BS1 4DJ",
  region: "England",
  country: "United Kingdom"
};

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

describe("contact store", () => {
  test("saves, lists every field, edits by id and deletes", async () => {
    const vault = memoryDocuments();
    const times = ["2026-11-17T10:00:00Z", "2026-11-17T11:00:00Z"];
    const contacts = createVaultContacts({
      vault,
      now: () => new Date(times.shift() ?? ""),
      newId: () => "0123456789abcdef01234567"
    });
    expect(await contacts.save({ contact: { ...ALEX, name: "  Alex   Morgan " } })).toBe("saved");
    expect(await contacts.list()).toEqual([
      { id: "0123456789abcdef01234567", ...ALEX, savedAt: "2026-11-17T10:00:00.000Z" }
    ]);
    // An edit gives every field: a blank one is removed.
    await contacts.save({ id: "0123456789abcdef01234567", contact: { ...ALEX, addressLine2: "", phone: "" } });
    const { addressLine2: _line2, phone: _phone, ...kept } = ALEX;
    expect(await contacts.list()).toEqual([
      { id: "0123456789abcdef01234567", ...kept, savedAt: "2026-11-17T11:00:00.000Z" }
    ]);
    await expect(
      contacts.save({ id: "fedcba9876543210fedcba98", contact: { name: "Nobody" } })
    ).rejects.toThrow("There are no saved details to change");
    expect(await contacts.remove("fedcba9876543210fedcba98")).toBe(false);
    expect(await contacts.remove("0123456789abcdef01234567")).toBe(true);
    expect(await contacts.list()).toEqual([]);
  });

  test("a vault from before contact details loads with none, and the other kinds are untouched", async () => {
    const vault = memoryDocuments();
    vault.documents.set("vault-keys", { version: 1, keys: [] });
    const contacts = createVaultContacts({ vault });
    expect(await contacts.list()).toEqual([]);
    await contacts.save({ contact: { name: "Sam Lee" } });
    expect(vault.documents.get("vault-keys")).toEqual({ version: 1, keys: [] });
  });

  test("limits: only a name is required, light email and phone checks, field lengths, 64 items", async () => {
    const vault = memoryDocuments();
    let next = 0;
    const contacts = createVaultContacts({
      vault,
      newId: () => (next++).toString(16).padStart(24, "0")
    });
    await expect(contacts.save({ contact: { email: "a@b.com" } })).rejects.toThrow("name (missing)");
    await expect(contacts.save({ contact: { name: "A", email: "a.b.com" } })).rejects.toThrow("email (not_email)");
    await expect(contacts.save({ contact: { name: "A", phone: "call me" } })).rejects.toThrow("phone (not_phone)");
    await expect(contacts.save({ contact: { name: "A".repeat(129) } })).rejects.toThrow("name (too_long)");
    await expect(contacts.save({ contact: { name: "A", city: "Bris\ntol" } })).rejects.toThrow("city (not_one_line)");
    expect(await contacts.save({ contact: { name: "A".repeat(128) } })).toBe("saved");
    for (let index = 1; index < 64; index += 1) await contacts.save({ contact: { name: `P${index}` } });
    await expect(contacts.save({ contact: { name: "One more" } })).rejects.toThrow("at most 64");
    expect(await contacts.list()).toHaveLength(64);
  });

  test("an unreadable document is refused, not guessed at", async () => {
    const vault = memoryDocuments();
    const contacts = createVaultContacts({ vault });
    const record = { id: "0123456789abcdef01234567", name: "A", savedAt: "2026-11-17T10:00:00.000Z" };
    for (const document of [
      { version: 2, contacts: [] },
      { version: 1, contacts: [{ ...record, passport: "X123" }] },
      { version: 1, contacts: [{ ...record, email: "nope" }] },
      { version: 1, contacts: [{ ...record, id: "1" }] },
      { version: 1, contacts: [{ ...record, city: "  Bristol" }] }
    ]) {
      vault.documents.set("vault-contacts", document);
      await expect(contacts.list()).rejects.toThrow("Saved contact details could not be read");
    }
  });
});

describe("the engine's broker", () => {
  test("lists contact details in full, without ids or times, and cannot touch the document", async () => {
    const vault = memoryDocuments();
    const siteSecrets = createSiteSecrets({ vault });
    const host = createVaultHost({
      vault,
      siteSecrets,
      tempDirectory: mkdtempSync(path.join(tmpdir(), "arden-vault-test-"))
    });
    await host.contacts.save({ contact: ALEX });
    const broker = host.brokerVault({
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
    const parsed = parseCredentialVaultRequest({
      type: "credential_vault_request",
      requestId: "r1",
      operation: "list_vault"
    });
    if (parsed?.kind !== "request") throw new Error("refused");
    expect(await executeCredentialVaultRequest(broker, parsed.request)).toEqual({
      keys: [],
      passwords: [],
      contacts: [ALEX],
      cards: []
    });
    for (const operation of ["read_document", "clear_document"])
      expect(
        parseCredentialVaultRequest({
          type: "credential_vault_request",
          requestId: "r1",
          operation,
          target: { documentKey: "vault-contacts", binding: "vault-contacts.v1" }
        })
      ).toEqual({ kind: "invalid", requestId: "r1" });
    expect(
      parseCredentialVaultRequest({
        type: "credential_vault_request",
        requestId: "r1",
        operation: "write_document",
        target: { documentKey: "vault-contacts", binding: "vault-contacts.v1" },
        value: { version: 1, contacts: [] }
      })
    ).toEqual({ kind: "invalid", requestId: "r1" });
    host.close();
  });
});

describe("the contact dialog", () => {
  test("is ready once Name is filled; says why a field is refused", () => {
    expect(readContactForm(contactForm())).toEqual({ kind: "incomplete" });
    // Every refused field says why at once, with Name still empty.
    expect(readContactForm({ ...contactForm(), email: "alex", phone: "x1", postalCode: "1".repeat(33) })).toEqual({
      kind: "refused",
      messages: {
        email: "Use an email address, such as alex@example.com.",
        phone: "Use digits, spaces, +, -, ( and ) only.",
        postalCode: "Postal code is at most 32 characters."
      }
    });
    expect(readContactForm({ ...contactForm(), name: " Alex ", city: "Bristol" })).toEqual({
      kind: "ready",
      contact: { name: "Alex", city: "Bristol" }
    });
  });

  test("an edit is unchanged until a field changes, and can clear a field", () => {
    expect(readContactForm(contactForm(ALEX), ALEX)).toEqual({ kind: "unchanged" });
    expect(readContactForm({ ...contactForm(ALEX), city: " Bristol " }, ALEX)).toEqual({ kind: "unchanged" });
    const { addressLine2: _line2, ...rest } = ALEX;
    expect(readContactForm({ ...contactForm(ALEX), addressLine2: "" }, ALEX)).toEqual({
      kind: "ready",
      contact: rest
    });
  });

  test("a row shows the address ending with the country, else the email or phone", () => {
    expect(contactSub(ALEX)).toBe("12 Marsh Lane, Flat 2, Bristol BS1 4DJ, England, United Kingdom");
    expect(contactSub({ name: "Sam", email: "sam@example.com", phone: "123" })).toBe("sam@example.com");
    expect(contactSub({ name: "Sam" })).toBeUndefined();
  });
});
