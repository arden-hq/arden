import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { BROKER_OPERATION, BROKER_KIND } from "./brokerValues";
import { pay, profile, NUMBER, CODE, NOW, VISA, memoryDocuments, cardsOn, createSiteSecrets, createVaultHost, executeCredentialVaultRequest, parseCredentialVaultRequest } from "./vaultCardRig";

describe("card store", () => {
  test("lists safe fields only; a number already saved is not added twice", async () => {
    const vault = memoryDocuments();
    const cards = cardsOn(vault);
    expect(await cards.add(VISA)).toBe("saved");
    expect(await cards.add({ ...VISA, nameOnCard: "Sam" })).toBe("exists");
    const listed = await cards.list();
    expect(listed).toEqual([
      {
        id: expect.stringMatching(/^[0-9a-f]{24}$/),
        brand: "Visa",
        last4: "4242",
        expiry: "08/28",
        nameOnCard: "Alex Morgan",
        savedAt: NOW.toISOString()
      }
    ]);
    expect(JSON.stringify(listed)).not.toContain(NUMBER);
    expect(JSON.stringify(listed)).not.toContain(`"${CODE}"`);
  });

  test("a refused card writes nothing; Luhn, expiry and code length are checked", async () => {
    const vault = memoryDocuments();
    const cards = cardsOn(vault);
    for (const bad of [
      { ...VISA, number: "4242 4242 4242 4241" },
      { ...VISA, expiry: "10/26" },
      { ...VISA, securityCode: "1234" },
      { ...VISA, number: "3782 822463 10005", securityCode: "123" },
      { ...VISA, nameOnCard: "" }
    ])
      await expect(cards.add(bad)).rejects.toThrow("Card refused");
    expect(vault.documents.size).toBe(0);
    expect(await cards.add({ ...VISA, number: "3782 822463 10005", securityCode: "1234" })).toBe(
      "saved"
    );
  });

  test("an edit keeps the number and the code; delete removes it", async () => {
    const cards = cardsOn();
    await cards.add({ ...VISA, billingContactId: "a".repeat(24) });
    const [saved] = await cards.list();
    if (!saved) throw new Error("not saved");
    await cards.change(saved.id, { expiry: "09 / 29", nameOnCard: "A Morgan", billingContactId: "" });
    const resolved = await cards.resolve(saved.id);
    expect(resolved?.card).toEqual({
      number: NUMBER,
      expiry: { month: 9, year: 2029 },
      securityCode: CODE,
      nameOnCard: "A Morgan"
    });
    await expect(cards.change(saved.id, { expiry: "1/20", nameOnCard: "A" })).rejects.toThrow();
    expect(await cards.remove(saved.id)).toBe(true);
    expect(await cards.list()).toEqual([]);
  });

  test("the engine's broker lists safe fields and may not touch the document", async () => {
    const vault = memoryDocuments();
    const host = createVaultHost({
      vault,
      siteSecrets: createSiteSecrets({ vault }),
      tempDirectory: mkdtempSync(path.join(tmpdir(), "arden-vault-test-"))
    });
    await host.contacts.save({ contact: { name: "Alex Morgan" } });
    const [contact] = await host.contacts.list();
    await host.cards.add({ ...VISA, expiry: "08/40", billingContactId: contact?.id ?? "" });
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
    const listed = await executeCredentialVaultRequest(broker, {
      operation: "list_vault",
      requestId: "r1"
    });
    expect(listed).toMatchObject({
      cards: [
        {
          id: expect.stringMatching(/^[0-9a-f]{24}$/),
          brand: "Visa",
          last4: "4242",
          expiry: "08/40",
          nameOnCard: "Alex Morgan",
          billingName: "Alex Morgan"
        }
      ]
    });
    expect(JSON.stringify(listed)).not.toContain(NUMBER);
    for (const operation of ["read_document", "clear_document"])
      expect(
        parseCredentialVaultRequest({
          type: "credential_vault_request",
          requestId: "r1",
          operation,
          target: { documentKey: "vault-cards", binding: "vault-cards.v1" }
        })
      ).toEqual({ kind: "invalid", requestId: "r1" });
    for (const operation of ["list_vault", "find_secrets"]) {
      const parsed = parseCredentialVaultRequest({
        type: "credential_vault_request",
        requestId: "r2",
        operation,
        ...(operation === BROKER_OPERATION.findSecrets ? { text: `${NUMBER} ${CODE}` } : {})
      });
      if (parsed?.kind !== BROKER_KIND.request) throw new Error("refused");
      const answer = JSON.stringify(await executeCredentialVaultRequest(broker, parsed.request));
      expect(answer).not.toContain(NUMBER);
      expect(answer).not.toContain(`"${CODE}"`);
    }
  });
});

describe("Touch ID", () => {
  const system = {
    canPromptTouchID: () => true,
    promptTouchID: async () => {}
  };
  function touchIdAsMainDoes(isPackaged: boolean, env: Record<string, string>) {
    const paths = new Map<string, string>([["temp", tmpdir()]]);
    const app = {
      isPackaged,
      setPath: (name: string, value: string) => void paths.set(name, value),
      getPath: (name: string) => paths.get(name) ?? ""
    };
    const applied = profile.applyEphemeralProfile(app, env);
    const prompted: string[] = [];
    const touchId = pay.touchIdFor({
      systemPreferences: { ...system, promptTouchID: async (reason: string) => void prompted.push(reason) },
      throwaway: profile.onThrowawayProfile(app, applied),
      env
    });
    return { touchId, prompted, applied };
  }
  const throwawayFolder = () => {
    const root = mkdtempSync(path.join(tmpdir(), "arden-ephemeral-dev-"));
    mkdirSync(path.join(root, "electron"));
    return path.join(root, "electron");
  };

  test("the stand-in never answers unless main moved the profile to a throwaway folder", async () => {
    const elsewhere = mkdtempSync(path.join(tmpdir(), "arden-kept-profile-"));
    const cases: Array<[boolean, Record<string, string>]> = [
      [false, { ARDEN_EPHEMERAL: "1", ARDEN_TOUCH_ID_STANDIN: "approve" }],
      [true, { ARDEN_EPHEMERAL: "1", ARDEN_DESKTOP_USER_DATA: throwawayFolder(), ARDEN_TOUCH_ID_STANDIN: "approve" }],
      [false, { ARDEN_EPHEMERAL: "1", ARDEN_DESKTOP_USER_DATA: path.join(elsewhere, "electron"), ARDEN_TOUCH_ID_STANDIN: "approve" }],
      [false, { ARDEN_EPHEMERAL: "1", ARDEN_DESKTOP_USER_DATA: homedir(), ARDEN_TOUCH_ID_STANDIN: "approve" }],
      [false, { ARDEN_EPHEMERAL: "1", ARDEN_DESKTOP_USER_DATA: throwawayFolder(), ARDEN_TOUCH_ID_STANDIN: "yes" }]
    ];
    for (const [isPackaged, env] of cases) {
      const { touchId, prompted } = touchIdAsMainDoes(isPackaged, env);
      await touchId.prompt("pay $1.00 at shop");
      expect(prompted).toEqual(["pay $1.00 at shop"]);
    }

    const throwaway = touchIdAsMainDoes(false, {
      ARDEN_EPHEMERAL: "1",
      ARDEN_DESKTOP_USER_DATA: throwawayFolder(),
      ARDEN_TOUCH_ID_STANDIN: "deny"
    });
    await expect(throwaway.touchId.prompt("pay")).rejects.toThrow();
    expect(throwaway.prompted).toEqual([]);
  });
});
