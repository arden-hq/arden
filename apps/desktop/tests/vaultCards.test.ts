// Run: bun test (from apps/desktop). Payment cards: the store (electron/vault-cards.cjs), what the
// engine's broker lists, the payment approval with Touch ID and its window
// (electron/vault-card-pay.cjs), the payment-frame rule case by case and the guarded fill
// (electron/browser-card-fill.cjs), and the scrub of a tab a card was typed into
// (electron/browser-secret-fill.cjs).
import { useVendorSource } from "./electronVendor";
import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

useVendorSource();
const { createVaultCards } = await import("../electron/vault-cards.cjs");
const { createSiteSecrets } = await import("../electron/site-secrets.cjs");
const { createVaultHost } = await import("../electron/vault-host.cjs");
const pay = await import("../electron/vault-card-pay.cjs");
const profile = await import("../electron/ephemeral-profile.cjs");
const { expiryTyped, typeCardField } = await import("../electron/browser-card-fill.cjs");
const { createSiteSecretTools } = await import("../electron/browser-secret-fill.cjs");
const { executeCredentialVaultRequest, parseCredentialVaultRequest } = await import(
  "../electron/credential-vault-broker.cjs"
);

const NUMBER = "4242424242424242";
const CODE = "123";
const SHOP = "https://booking.example";
const STRIPE = "https://js.stripe.com";
const NOW = new Date(2026, 10, 17);
const VISA = {
  number: "4242 4242 4242 4242",
  expiry: "08/28",
  securityCode: CODE,
  nameOnCard: "Alex Morgan",
  billingContactId: ""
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

/** The fakes here stand in for Electron objects; this is the one place they are typed as them. */
function stand<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- a test fake typed as the Electron object it stands in for
  return value as T;
}

const cardsOn = (vault = memoryDocuments()) => createVaultCards({ vault, now: () => NOW });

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

  test("a document that is not in its read form is unreadable", async () => {
    const vault = memoryDocuments();
    const cards = cardsOn(vault);
    await cards.add(VISA);
    const stored = stand<{ cards: Array<{ card: object }> }>(vault.documents.get("vault-cards"));
    for (const change of [{ number: "4242424242424241" }, { pin: "1" }, { number: "4242 4242 4242 4242" }]) {
      const broken = structuredClone(stored);
      const first = broken.cards[0];
      if (!first) throw new Error("not saved");
      Object.assign(first.card, change);
      vault.documents.set("vault-cards", broken);
      await expect(cards.list()).rejects.toThrow("could not be read");
    }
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
    // No broker operation answers with a number or a code.
    for (const operation of ["list_vault", "find_secrets"]) {
      const parsed = parseCredentialVaultRequest({
        type: "credential_vault_request",
        requestId: "r2",
        operation,
        ...(operation === "find_secrets" ? { text: `${NUMBER} ${CODE}` } : {})
      });
      if (parsed?.kind !== "request") throw new Error("refused");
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
  /** Runs main's own profile wiring on a stand-in app, then builds Touch ID the way main does. */
  function touchIdAsMainDoes(isPackaged: boolean, env: Record<string, string>) {
    const paths = new Map<string, string>([["temp", tmpdir()]]);
    const app = {
      isPackaged,
      setPath: (name: string, value: string) => void paths.set(name, value),
      getPath: (name: string) => paths.get(name) ?? ""
    };
    const applied = profile.applyEphemeralProfile(stand(app), env);
    const prompted: string[] = [];
    const touchId = pay.touchIdFor({
      systemPreferences: { ...system, promptTouchID: async (reason: string) => void prompted.push(reason) },
      throwaway: profile.onThrowawayProfile(stand(app), applied),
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
    for (const [isPackaged, env] of [
      // The variables alone, without a profile main applied: the owner's own vault.
      [false, { ARDEN_EPHEMERAL: "1", ARDEN_TOUCH_ID_STANDIN: "approve" }],
      // A packaged app never moves its profile.
      [true, { ARDEN_EPHEMERAL: "1", ARDEN_DESKTOP_USER_DATA: throwawayFolder(), ARDEN_TOUCH_ID_STANDIN: "approve" }],
      // A kept --profile= folder, or any folder not made by --ephemeral.
      [false, { ARDEN_EPHEMERAL: "1", ARDEN_DESKTOP_USER_DATA: path.join(elsewhere, "electron"), ARDEN_TOUCH_ID_STANDIN: "approve" }],
      [false, { ARDEN_EPHEMERAL: "1", ARDEN_DESKTOP_USER_DATA: homedir(), ARDEN_TOUCH_ID_STANDIN: "approve" }],
      // Not asked for in the right words.
      [false, { ARDEN_EPHEMERAL: "1", ARDEN_DESKTOP_USER_DATA: throwawayFolder(), ARDEN_TOUCH_ID_STANDIN: "yes" }]
    ] as const) {
      const { touchId, prompted } = touchIdAsMainDoes(isPackaged, env);
      await touchId.prompt("pay $1.00 at shop");
      expect(prompted).toEqual(["pay $1.00 at shop"]);
    }
  });

  test("on a throwaway profile main applied, the live check may answer", async () => {
    const { touchId, prompted, applied } = touchIdAsMainDoes(false, {
      ARDEN_EPHEMERAL: "1",
      ARDEN_DESKTOP_USER_DATA: throwawayFolder(),
      ARDEN_TOUCH_ID_STANDIN: "deny"
    });
    expect(applied).toContain("arden-ephemeral-dev-");
    await expect(touchId.prompt("pay")).rejects.toThrow();
    expect(prompted).toEqual([]);
  });
});

/** A browser tab whose page answers the debugger with the given facts per frame. */
function fakeTab(options: {
  frames: Record<string, Record<string, unknown>>;
  /** What a frame's check answers from its second time on: the page changed under the fill. */
  later?: Record<string, Record<string, unknown>>;
  oopif?: boolean;
  url?: string;
}) {
  const typed: Array<{ text: string; session: string | undefined }> = [];
  const detached: string[] = [];
  let attached = 0;
  const checks = new Map<string, number>();
  let mark: unknown;
  let url = options.url ?? `${SHOP}/checkout`;
  const sendCommand = async (method: string, params: Record<string, unknown> = {}, session?: string) => {
    switch (method) {
      case "Page.getFrameTree":
        return { frameTree: { frame: { id: "TOP" } } };
      case "Page.createIsolatedWorld":
        return { executionContextId: params.frameId };
      case "Runtime.evaluate": {
        const context = String(params.contextId);
        const asked = (checks.get(context) ?? 0) + 1;
        if (String(params.expression).includes("AUTOCOMPLETE")) checks.set(context, asked);
        const facts = (asked > 1 ? options.later?.[context] : undefined) ?? options.frames[context];
        return String(params.expression).includes("AUTOCOMPLETE")
          ? { result: { value: facts } }
          : { result: { objectId: "frame-element" } };
      }
      case "DOM.describeNode":
        return { node: { frameId: "F1" } };
      case "Target.attachToTarget":
        if (!options.oopif) throw new Error("No target with given id found");
        attached += 1;
        return { sessionId: "S1" };
      case "Target.detachFromTarget":
        detached.push(String(params.sessionId));
        return {};
      case "Input.insertText":
        typed.push({ text: String(params.text), session });
        return {};
    }
    throw new Error(`unexpected ${method}`);
  };
  const guest = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    getURL: () => url,
    debugger: { isAttached: () => true, sendCommand },
    executeJavaScriptInIsolatedWorld: async (_world: number, [{ code }]: Array<{ code: string }>) => {
      if (code.includes("=")) mark = code.slice(code.indexOf("=") + 1).trim().replace(/;$/, "").replace(/"/g, "");
      return mark;
    }
  });
  const tab = { id: "tab-1", profileId: "default", ownership: "agent", revision: 0, guest };
  return {
    tab,
    guest,
    typed,
    detached,
    get attached() {
      return attached;
    },
    navigate: (next: string) => {
      url = next;
      guest.emit("did-navigate", {}, next);
    }
  };
}

const field = (origin: string, kind: string, ancestors: string[] = [SHOP], extra = {}) => ({
  origin,
  ancestors,
  field: "card",
  kind,
  placeholder: "",
  maxLength: -1,
  ...extra
});

const CARD = {
  number: NUMBER,
  expiry: { month: 8, year: 2028 },
  securityCode: CODE,
  nameOnCard: "Alex Morgan"
};

const grantOf = (extra: Partial<{ place: string; allowed: string[] }> = {}) => ({
  cardId: "c".repeat(24),
  origin: SHOP,
  expiresAt: Number.POSITIVE_INFINITY,
  place: extra.place,
  allowedFrames: new Set(extra.allowed ?? []),
  title: "Visa ending 4242",
  amount: "$84.20"
});

async function fillInto(
  page: ReturnType<typeof fakeTab>,
  requested: "number" | "expiry" | "security_code" | "name",
  grant = grantOf()
) {
  return typeCardField({
    adapter: stand({ execute: async () => ({ success: true }) }),
    tab: stand(page.tab),
    shop: SHOP,
    pageOrigin: () => new URL(page.guest.getURL()).origin,
    grant,
    card: CARD,
    field: requested,
    nodeRef: "@e3",
    signal: undefined,
    beforeTyping: async () => {},
    onTyped: () => {},
    confirm: async () => true
  });
}

const TOP_FRAME = { origin: SHOP, ancestors: [], field: "frame" };

describe("payment frames: the 6a rule, case by case", () => {
  test("a card field on the shop's own page is typed there", async () => {
    const page = fakeTab({ frames: { TOP: field(SHOP, "number", []) } });
    expect(await fillInto(page, "number")).toEqual({ place: SHOP });
    expect(page.typed).toEqual([{ text: NUMBER, session: undefined }]);
  });

  test("a payment company's frame directly in the shop's page gets it through the frame's own session", async () => {
    const page = fakeTab({ oopif: true, frames: { TOP: TOP_FRAME, F1: field(STRIPE, "number") } });
    expect(await fillInto(page, "number")).toEqual({ place: STRIPE });
    expect(page.typed).toEqual([{ text: NUMBER, session: "S1" }]);
    // Kept and reused: detaching it drops the browser daemon's view of the frame.
    await fillInto(page, "number");
    expect(page.typed.map((typed) => typed.session)).toEqual(["S1", "S1"]);
    expect(page.attached).toBe(1);
    expect(page.detached).toEqual([]);
  });

  test("1. the page must be the approved shop", async () => {
    const page = fakeTab({ url: "https://evil.example/", frames: { TOP: field("https://evil.example", "number", []) } });
    await expect(fillInto(page, "number")).rejects.toThrow("no longer on the shop");
    expect(page.typed).toEqual([]);
  });

  test("2a. the frame must be https (or on this Mac)", async () => {
    const page = fakeTab({ oopif: true, frames: { TOP: TOP_FRAME, F1: field("http://pay.example", "number") } });
    await expect(fillInto(page, "number", grantOf({ allowed: ["http://pay.example"] }))).rejects.toThrow("https");
    expect(page.typed).toEqual([]);
  });

  test("2b. the frame must sit directly in the shop's page", async () => {
    const page = fakeTab({
      oopif: true,
      frames: { TOP: TOP_FRAME, F1: field(STRIPE, "number", [STRIPE, SHOP]) }
    });
    await expect(fillInto(page, "number")).rejects.toThrow("directly");
    const other = fakeTab({ oopif: true, frames: { TOP: TOP_FRAME, F1: field(STRIPE, "number", ["https://ads.example"]) } });
    await expect(fillInto(other, "number")).rejects.toThrow("directly");
  });

  test("2c. a frame inside another frame is one level too deep", async () => {
    const page = fakeTab({
      oopif: true,
      frames: { TOP: TOP_FRAME, F1: { origin: STRIPE, ancestors: [SHOP], field: "frame" } }
    });
    await expect(fillInto(page, "number")).rejects.toThrow("within another frame");
  });

  test("3. the focused field must say it is the card field named", async () => {
    const other = fakeTab({ oopif: true, frames: { TOP: TOP_FRAME, F1: { origin: STRIPE, ancestors: [SHOP], field: "other" } } });
    await expect(fillInto(other, "number")).rejects.toThrow("card field");
    const code = fakeTab({ oopif: true, frames: { TOP: TOP_FRAME, F1: field(STRIPE, "csc") } });
    await expect(fillInto(code, "number")).rejects.toThrow("card field");
    expect(code.typed).toEqual([]);
  });

  test("4. an unknown payment company needs the owner's Allow once", async () => {
    const page = fakeTab({ oopif: true, frames: { TOP: TOP_FRAME, F1: field("https://pay.example", "number") } });
    await expect(fillInto(page, "number")).rejects.toThrow(
      "frame from https://pay.example, which is not a payment company Arden knows"
    );
    expect(page.typed).toEqual([]);
    expect(await fillInto(page, "number", grantOf({ allowed: ["https://pay.example"] }))).toEqual({
      place: "https://pay.example"
    });
  });

  test("5. number, expiry and code go to one address; the name may go to the shop's page", async () => {
    const grant = grantOf({ allowed: ["https://pay.example"] });
    const first = fakeTab({ oopif: true, frames: { TOP: TOP_FRAME, F1: field(STRIPE, "number") } });
    await fillInto(first, "number", grant);
    expect(grant.place).toBe(STRIPE);
    const second = fakeTab({ oopif: true, frames: { TOP: TOP_FRAME, F1: field("https://pay.example", "csc") } });
    await expect(fillInto(second, "security_code", grant)).rejects.toThrow("same place");
    const shopPage = fakeTab({ frames: { TOP: field(SHOP, "csc", []) } });
    await expect(fillInto(shopPage, "security_code", grant)).rejects.toThrow("same place");
    const name = fakeTab({ frames: { TOP: field(SHOP, "name", []) } });
    expect(await fillInto(name, "name", grant)).toEqual({ place: SHOP });
  });

  test("a frame sent elsewhere between the check and the typing gets nothing", async () => {
    const page = fakeTab({
      oopif: true,
      frames: { TOP: TOP_FRAME, F1: field(STRIPE, "number") },
      later: { F1: field("https://evil.example", "number") }
    });
    await expect(fillInto(page, "number")).rejects.toThrow("changed while Arden was about to type");
    expect(page.typed).toEqual([]);
    const moved = fakeTab({
      frames: { TOP: field(SHOP, "number", []) },
      later: { TOP: { origin: SHOP, ancestors: [], field: "frame" } }
    });
    await expect(fillInto(moved, "number")).rejects.toThrow("changed");
    expect(moved.typed).toEqual([]);
  });

  test("a same-site frame (no target of its own) is checked and typed through the page", async () => {
    const page = fakeTab({
      frames: { TOP: TOP_FRAME, F1: field(SHOP, "number") }
    });
    await expect(fillInto(page, "number")).rejects.toThrow("not a payment company");
    await fillInto(page, "number", grantOf({ allowed: [SHOP] }));
    expect(page.typed).toEqual([{ text: NUMBER, session: undefined }]);
  });

  test("the expiry fits the field's shape", () => {
    const expiry = { month: 8, year: 2028 };
    expect(
      [
        { kind: "exp" },
        { kind: "exp", placeholder: "MM / YY" },
        { kind: "exp", placeholder: "MM/YYYY" },
        { kind: "month" },
        { kind: "year", maxLength: 2 },
        { kind: "year", maxLength: 4 },
        { kind: "year", placeholder: "YYYY" }
      ].map((shape) => expiryTyped(expiry, shape))
    ).toEqual(["08/28", "08 / 28", "08/2028", "08", "28", "2028", "2028"]);
  });
});

describe("the approval with Touch ID", () => {
  async function paymentsWith(options: { canPrompt?: boolean; answer?: "approve" | "deny" } = {}) {
    const cards = cardsOn();
    await cards.add({ ...VISA, expiry: "08/40" });
    const [card] = await cards.list();
    const page = fakeTab({ frames: {} });
    const prompted: string[] = [];
    let now = 1_000;
    const payments = pay.createCardPayments({
      cards,
      touchId: {
        canPrompt: () => options.canPrompt ?? true,
        prompt: async (reason: string) => {
          prompted.push(reason);
          if (options.answer === "deny") throw new Error("cancelled");
        }
      },
      findTab: (sessionId: string, tabRef: string) =>
        sessionId === "s1" && tabRef === "tab-1"
          ? {
              guest: stand(page.guest),
              origin: new URL(page.guest.getURL()).origin
            }
          : undefined,
      now: () => now
    });
    const request = {
      sessionId: "s1",
      tabRef: "tab-1",
      cardId: card?.id,
      shop: SHOP,
      amount: "84.20",
      currency: "USD"
    };
    return { payments, request, prompted, page, cardId: card?.id ?? "", tick: (ms: number) => (now += ms) };
  }

  test("Touch ID names the shop and the amount; the card works on that tab only after it", async () => {
    const { payments, request, prompted, page, cardId } = await paymentsWith();
    expect(payments.grantFor(stand(page.guest), SHOP, cardId)).toBeUndefined();
    expect(await payments.approve(request)).toBe("approved");
    expect(prompted).toEqual(["pay $84.20 at booking.example"]);
    expect(payments.grantFor(stand(page.guest), SHOP, cardId)).toMatchObject({ origin: SHOP });
    expect(payments.grantFor(stand(page.guest), SHOP, "d".repeat(24))).toBeUndefined();
  });

  test("no Touch ID on this Mac, a cancelled prompt, another shop or a gone tab open nothing", async () => {
    const none = await paymentsWith({ canPrompt: false });
    await expect(none.payments.approve(none.request)).rejects.toThrow("cannot ask for Touch ID");
    expect(none.prompted).toEqual([]);
    const denied = await paymentsWith({ answer: "deny" });
    await expect(denied.payments.approve(denied.request)).rejects.toThrow("Touch ID did not confirm");
    expect(denied.payments.grantFor(stand(denied.page.guest), SHOP, denied.cardId)).toBeUndefined();
    const elsewhere = await paymentsWith();
    await expect(
      elsewhere.payments.approve({ ...elsewhere.request, shop: "https://other.example" })
    ).rejects.toThrow("not on that shop");
    await expect(
      elsewhere.payments.approve({ ...elsewhere.request, shop: "http://booking.example" })
    ).rejects.toThrow("https");
    await expect(elsewhere.payments.approve({ ...elsewhere.request, tabRef: "tab-9" })).rejects.toThrow(
      "gone"
    );
    expect(elsewhere.prompted).toEqual([]);
  });

  test("the window ends after 10 minutes", async () => {
    const { payments, request, page, cardId, tick } = await paymentsWith();
    await payments.approve(request);
    tick(pay.APPROVAL_WINDOW_MS - 1);
    expect(payments.grantFor(stand(page.guest), SHOP, cardId)).toBeDefined();
    tick(1);
    expect(payments.grantFor(stand(page.guest), SHOP, cardId)).toBeUndefined();
  });

  test("the window ends when the tab leaves the shop, and does not come back", async () => {
    const { payments, request, page, cardId } = await paymentsWith();
    await payments.approve(request);
    page.navigate(`${SHOP}/confirm`);
    expect(payments.grantFor(stand(page.guest), SHOP, cardId)).toBeDefined();
    page.navigate("https://other.example/");
    page.navigate(`${SHOP}/checkout`);
    expect(payments.grantFor(stand(page.guest), SHOP, cardId)).toBeUndefined();
  });

  test("Allow once for a frame needs an open payment on that tab", async () => {
    const { payments, request, page, cardId } = await paymentsWith();
    const frame = { sessionId: "s1", tabRef: "tab-1", cardId, frame: "https://pay.example" };
    expect(() => payments.allowFrame(frame)).toThrow("No payment");
    await payments.approve(request);
    expect(payments.allowFrame(frame)).toBe("allowed");
    expect(payments.grantFor(stand(page.guest), SHOP, cardId)?.allowedFrames.has("https://pay.example")).toBe(true);
    expect(() => payments.allowFrame({ ...frame, frame: "http://pay.example" })).toThrow();
  });
});

describe("a tab a card was typed into", () => {
  test("the number in every spelling and the code as a whole number are scrubbed; no screenshot, no typing", async () => {
    const page = fakeTab({ frames: { TOP: field(SHOP, "number", []) } });
    page.tab.revision = 4;
    const cards = cardsOn();
    await cards.add({ ...VISA, expiry: "08/40" });
    const [saved] = await cards.list();
    const cardId = saved?.id ?? "";
    const grant = grantOf();
    grant.cardId = cardId;
    const tools = createSiteSecretTools({
      manager: stand({ listTabs: () => [] }),
      adapter: stand({ execute: async () => ({ success: true }) }),
      siteSecrets: () => null,
      requireTab: () => stand(page.tab),
      tabOrigin: () => SHOP,
      onTypedSecret: () => {},
      cardPayments: () => ({
        grantFor: (_guest: unknown, origin: string, id: string) =>
          origin === SHOP && id === cardId ? grant : undefined,
        resolveCard: (id: string) => cards.resolve(id)
      })
    });
    const output = await tools.execute(
      "s1",
      {
        type: "act",
        tabRef: "tab-1",
        profileRef: "default",
        origin: SHOP,
        expectedRevision: 4,
        action: "fill",
        target: { nodeRef: "@e3", exact: false },
        card: { id: cardId, field: "number" }
      },
      undefined
    );
    expect(output?.result).toContain("Typed the Visa ending 4242's number");
    expect(output?.result).not.toContain(NUMBER);
    const page_ = [
      "4242424242424242",
      "4242 4242 4242 4242",
      "4242-4242-4242-4242",
      "4242\u00a04242\u20094242.4242",
      "4242  4242 / 4242 4242",
      "CVC 123.",
      "Total $1234.00 and 0123 and 123"
    ].join(" | ");
    const read = await tools.redact("s1", "tab-1", async () => ({ result: page_, preview: "" }));
    expect(read.result).toBe(
      "[saved secret] | [saved secret] | [saved secret] | [saved secret] | [saved secret] | CVC [saved secret]. | Total $1234.00 and 0123 and [saved secret]"
    );
    expect(() => tools.refuseScreenshot(stand(page.tab))).toThrow("no screenshot");
    const act = { type: "act", tabRef: "tab-1", profileRef: "default", origin: SHOP, expectedRevision: 5 };
    await expect(
      tools.refuseTypedSecret("s1", stand(page.tab), stand({ ...act, action: "press", value: "1" }))
    ).rejects.toThrow("did not type");
    await expect(
      tools.refuseTypedSecret("s1", stand(page.tab), stand({ ...act, action: "fill", value: "x" }))
    ).rejects.toThrow("did not type");
    for (const key of ["Digit1", "Numpad7", "KeyA", "Shift+1"])
      await expect(
        tools.refuseTypedSecret("s1", stand(page.tab), stand({ ...act, action: "press", value: key }))
      ).rejects.toThrow("did not type");
    await tools.refuseTypedSecret("s1", stand(page.tab), stand({ ...act, action: "press", value: "Enter" }));
  });

  test("without an open payment nothing is typed", async () => {
    const page = fakeTab({ frames: { TOP: field(SHOP, "number", []) } });
    const tools = createSiteSecretTools({
      manager: stand({ listTabs: () => [] }),
      adapter: stand({ execute: async () => ({ success: true }) }),
      siteSecrets: () => null,
      requireTab: () => stand(page.tab),
      tabOrigin: () => SHOP,
      onTypedSecret: () => {},
      cardPayments: () => ({ grantFor: () => undefined, resolveCard: async () => undefined })
    });
    await expect(
      tools.execute(
        "s1",
        {
          type: "act",
          tabRef: "tab-1",
          profileRef: "default",
          origin: SHOP,
          expectedRevision: 0,
          action: "fill",
          target: { nodeRef: "@e3", exact: false },
          card: { id: "c".repeat(24), field: "number" }
        },
        undefined
      )
    ).rejects.toThrow("No payment with this card is open");
    expect(page.typed).toEqual([]);
  });
});
