// Run: bun test (from apps/desktop). Payment cards: the store (electron/vault-cards.cjs), what the
// engine's broker lists, the payment approval with Touch ID and its window
// (electron/vault-card-pay.cjs), the payment-frame rule case by case and the guarded fill
// (electron/browser-card-fill.cjs), and the scrub of a tab a card was typed into
// (electron/browser-secret-fill.cjs).
import { useVendorSource } from "./electronVendor";
import { errorMessage } from "@arden-hq/std/errors";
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
const { sleepTab } = await import("../electron/browser-residency.cjs");
const gate = await import("../electron/browser-card-gate.cjs");
const toolHost = await import("../electron/browser-tool-host.cjs");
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
  /** Another element takes the focus between the check and the typing. */
  steal?: boolean;
  /**
   * What each frame's form controls hold (digits) and the frames inside it, for the check that
   * no control still holds the card. A frame missing here cannot be checked.
   */
  controls?: Record<string, { digits: string[]; frames?: string[] }>;
  /** Frames reachable only through a session of their own. */
  ownTargets?: string[];
}) {
  const typed: Array<{ text: string; session: string | undefined }> = [];
  const detached: string[] = [];
  let attached = 0;
  const checks = new Map<string, number>();
  let mainWorldReads = 0;
  let mark: unknown;
  // One page per history entry; a handle on an element belongs to the page it was made in.
  const entries = [
    { url: `${SHOP}/cart`, pageState: "cart-state" },
    { url: options.url ?? `${SHOP}/checkout`, pageState: "checkout-state" }
  ];
  let active = 1;
  let page = 1;
  const sendCommand = async (method: string, params: Record<string, unknown> = {}, session?: string) => {
    switch (method) {
      case "Page.getFrameTree":
        return { frameTree: { frame: { id: "TOP" } } };
      case "Page.createIsolatedWorld":
        return { executionContextId: params.frameId };
      case "Runtime.evaluate": {
        if (params.contextId === undefined && session === undefined) mainWorldReads += 1;
        const context = String(params.contextId);
        const expression = String(params.expression);
        if (expression.includes("__ardenFrames = frames")) {
          const reachable = session === undefined ? !(options.ownTargets ?? []).includes(context) : session === `S:${context}`;
          const held = options.controls?.[context];
          if (!reachable || !held) throw new Error("Cannot find context");
          return { result: { value: { digits: held.digits, frames: (held.frames ?? []).length } } };
        }
        const child = /__ardenFrames\[(\d+)\]/.exec(expression);
        if (child)
          return { result: { objectId: `frame:${options.controls?.[context]?.frames?.[Number(child[1])] ?? ""}` } };
        if (!String(params.expression).includes("AUTOCOMPLETE"))
          return { result: { objectId: `page${page}:${context}` } };
        const asked = (checks.get(context) ?? 0) + 1;
        checks.set(context, asked);
        const facts = (asked > 1 ? options.later?.[context] : undefined) ?? options.frames[context];
        return { result: { value: facts } };
      }
      case "Runtime.callFunctionOn": {
        const element = String(params.objectId);
        if (!element.startsWith(`page${page}:`)) throw new Error("Cannot find context");
        const declaration = String(params.functionDeclaration);
        if (declaration.includes("focused"))
          return { result: { value: { focused: options.steal !== true, value: typed.at(-1)?.text ?? "" } } };
        throw new Error(`unexpected function ${declaration.slice(0, 40)}`);
      }
      case "DOM.describeNode": {
        const element = String(params.objectId);
        return { node: { frameId: element.startsWith("frame:") ? element.slice(6) : "F1" } };
      }
      case "Target.attachToTarget":
        if ((options.ownTargets ?? []).includes(String(params.targetId)))
          return { sessionId: `S:${String(params.targetId)}` };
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
    getURL: () => entries[active]?.url ?? "",
    getTitle: () => "Checkout",
    debugger: { isAttached: () => true, sendCommand },
    navigationHistory: {
      getActiveIndex: () => active,
      getAllEntries: () => entries.map((entry) => ({ ...entry, title: "" })),
      removeEntryAtIndex: (index: number) => {
        if (index === active || index < 0 || index >= entries.length) return false;
        entries.splice(index, 1);
        if (index < active) active -= 1;
        return true;
      }
    },
    executeJavaScriptInIsolatedWorld: async (_world: number, [{ code }]: Array<{ code: string }>) => {
      if (code.includes("=")) mark = code.slice(code.indexOf("=") + 1).trim().replace(/;$/, "").replace(/"/g, "");
      return mark;
    }
  });
  const tab = {
    id: "tab-1",
    profileId: "default",
    ownership: "agent",
    revision: 0,
    cardTyped: false,
    sleeping: null,
    guest
  };
  const arrive = () => {
    page += 1;
    mark = undefined;
    guest.emit("did-navigate", {}, entries[active]?.url ?? "");
  };
  return {
    tab,
    guest,
    typed,
    detached,
    entries,
    get attached() {
      return attached;
    },
    get mainWorldReads() {
      return mainWorldReads;
    },
    navigate: (next: string) => {
      entries.splice(active + 1, entries.length, { url: next, pageState: `${next}-state` });
      active += 1;
      arrive();
    },
    back: () => {
      active -= 1;
      arrive();
    }
  };
}

const field = (origin: string, kind: string, ancestors: string[] = [SHOP], extra = {}) => ({
  origin,
  ancestors,
  field: "input",
  password: false,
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
  async function paymentsWith(
    options: { canPrompt?: boolean; answer?: "approve" | "deny"; frameThere?: boolean } = {}
  ) {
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
              tab: stand(page.tab),
              guest: stand(page.guest),
              origin: new URL(page.guest.getURL()).origin
            }
          : undefined,
      checkFrame: async (_tab: unknown, shop: string, frame: string) =>
        options.frameThere !== false && shop === SHOP && frame === "https://pay.example",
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
    expect(prompted).toEqual(["pay $84.20 at booking.example, the amount Arden read on the page"]);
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
    await expect(payments.allowFrame(frame)).rejects.toThrow("No payment");
    await payments.approve(request);
    expect(await payments.allowFrame(frame)).toBe("allowed");
    expect(payments.grantFor(stand(page.guest), SHOP, cardId)?.allowedFrames.has("https://pay.example")).toBe(true);
    await expect(payments.allowFrame({ ...frame, frame: "http://pay.example" })).rejects.toThrow();
  });

  test("Allow once is refused when the focused card field is not in a frame from that address", async () => {
    const { payments, request, page, cardId } = await paymentsWith({ frameThere: false });
    await payments.approve(request);
    await expect(
      payments.allowFrame({ sessionId: "s1", tabRef: "tab-1", cardId, frame: "https://pay.example" })
    ).rejects.toThrow("not in a frame from that address");
    expect(payments.grantFor(stand(page.guest), SHOP, cardId)?.allowedFrames.size).toBe(0);
  });
});

/** A tab with a saved card, checked out through the real secret tools on a fake page. */
async function typedTab(
  options: {
    steal?: boolean;
    frames?: Record<string, Record<string, unknown>>;
    controls?: Record<string, { digits: string[]; frames?: string[] }>;
    ownTargets?: string[];
  } = {}
) {
  const page = fakeTab({
    frames: options.frames ?? { TOP: field(SHOP, "number", []) },
    steal: options.steal ?? false,
    ...(options.controls === undefined ? {} : { controls: options.controls }),
    ...(options.ownTargets === undefined ? {} : { ownTargets: options.ownTargets })
  });
  page.tab.revision = 4;
  const cards = cardsOn();
  await cards.add({ ...VISA, securityCode: CODE, expiry: "08/40" });
  const [saved] = await cards.list();
  const cardId = saved?.id ?? "";
  const grant = grantOf();
  grant.cardId = cardId;
  const tools = createSiteSecretTools({
    manager: stand({ listTabs: () => [] }),
    adapter: stand({ execute: async () => ({ success: true }) }),
    siteSecrets: () => null,
    requireTab: () => stand(page.tab),
    tabOrigin: () => new URL(page.guest.getURL()).origin,
    onTypedSecret: () => {},
    cardPayments: () => ({
      grantFor: (_guest: unknown, origin: string, id: string) =>
        origin === SHOP && id === cardId ? grant : undefined,
      resolveCard: (id: string) => cards.resolve(id)
    })
  });
  const fill = (requested: "number" | "security_code") =>
    tools.execute(
      "s1",
      {
        type: "card_checkout",
        tabRef: "tab-1",
        profileRef: "default",
        origin: SHOP,
        expectedRevision: page.tab.revision,
        card: cardId,
        fields: [{ nodeRef: "@e3", field: requested }],
        payRef: "@e9"
      },
      undefined
    );
  return { page, tools, fill };
}

describe("a tab a card was typed into", () => {
  const read = (tools: ReturnType<typeof createSiteSecretTools>, text: string) =>
    tools.redact("s1", "tab-1", async () => ({ result: text, preview: "" }));
  const act = { type: "act", tabRef: "tab-1", profileRef: "default", origin: SHOP, expectedRevision: 5 };

  test("the number is scrubbed in every spacing for the tab's life; the code is never matched as text", async () => {
    const { page, tools, fill } = await typedTab();
    const output = await fill("number");
    expect(output?.result).toContain("Typed the Visa ending 4242's number");
    const shown = [
      "4242424242424242",
      "4242 4242 4242 4242",
      "4242-4242-4242-4242",
      "4242 4242 4242.4242",
      "4242  4242 / 4242 4242",
      `CVC ${CODE}.`,
      `Opened https://shop/checkout#000.001.${CODE}.998.999`
    ].join(" | ");
    const expected =
      `[saved secret] | [saved secret] | [saved secret] | [saved secret] | [saved secret] | CVC ${CODE}. | Opened https://shop/checkout#000.001.${CODE}.998.999`;
    expect((await read(tools, shown)).result).toBe(expected);
    // After the tab moves on, and after Back: the number is still scrubbed.
    page.navigate(`${SHOP}/done`);
    expect((await read(tools, "4242 4242 4242 4242")).result).toBe("[saved secret]");
    page.back();
    expect((await read(tools, "4242424242424242")).result).toBe("[saved secret]");
  });

  test("page reads of the tab show no text field's value, for the tab's life, whatever the value", async () => {
    const { page, tools, fill } = await typedTab();
    const snapshot = [
      '- textbox "Email" [ref=e3]: alex@example.com',
      `- textbox "Security code" [ref=e6]: ${CODE}`,
      '  - spinbutton "Quantity" [ref=e9]: 2',
      '- combobox "Country": United Kingdom',
      '- heading "Total $84.20" [level=1, ref=e1]',
      '- button "Pay" [ref=e2]'
    ].join("\n");
    expect(tools.scrubPage(stand(page.tab), { snapshot })).toEqual({ snapshot });
    await fill("number");
    const bare = [
      '- textbox "Email" [ref=e3]',
      '- textbox "Security code" [ref=e6]',
      '  - spinbutton "Quantity" [ref=e9]',
      '- combobox "Country"',
      '- heading "Total $84.20" [level=1, ref=e1]',
      '- button "Pay" [ref=e2]'
    ].join("\n");
    expect(tools.scrubPage(stand(page.tab), { snapshot })).toEqual({ snapshot: bare });
    page.navigate(`${SHOP}/done`);
    expect(tools.scrubPage(stand(page.tab), { snapshot })).toEqual({ snapshot: bare });
  });

  test("Back cannot bring the typed values back: the typed page's history entry is removed when the tab leaves it", async () => {
    const { page, fill } = await typedTab();
    await fill("number");
    expect(page.entries.map((entry) => entry.url)).toEqual([`${SHOP}/cart`, `${SHOP}/checkout`]);
    page.navigate(`${SHOP}/done`);
    expect(page.entries.map((entry) => entry.url)).toEqual([`${SHOP}/cart`, `${SHOP}/done`]);
    page.back();
    expect(page.guest.getURL()).toBe(`${SHOP}/cart`);
  });

  test("a tab that sleeps after a card was typed keeps no form values to wake with", async () => {
    const { page, fill } = await typedTab();
    await fill("number");
    expect(page.tab.cardTyped).toBe(true);
    const tab = stand<{ sleeping: { entries: Array<Record<string, unknown>> } | null }>(page.tab);
    sleepTab(stand(page.tab));
    expect(tab.sleeping?.entries.map((entry) => "pageState" in entry)).toEqual([false, false]);
    // A tab no card was typed in keeps its page state as before.
    const plain = fakeTab({ frames: {} });
    sleepTab(stand(plain.tab));
    const kept = stand<{ sleeping: { entries: Array<Record<string, unknown>> } | null }>(plain.tab);
    expect(kept.sleeping?.entries.map((entry) => entry.pageState)).toEqual(["cart-state", "checkout-state"]);
  });

  test("text that may not have landed in the checked field: outcome unknown, and the tab is held as if typed", async () => {
    const { page, fill } = await typedTab({ steal: true });
    await expect(fill("number")).rejects.toThrow("could not confirm it went into the card field");
    expect(page.tab.cardTyped).toBe(true);
  });

  test("page text is scrubbed before it is cut to size", async () => {
    const { page, tools, fill } = await typedTab();
    await fill("number");
    const text = `${"x".repeat(990)}4242 4242 4242 4242`;
    expect(tools.scrubPage(stand(page.tab), { snapshot: text })).toEqual({
      snapshot: `${"x".repeat(990)}[saved secret]`
    });
  });

  test("the frame card's check: the focused card field is in a frame from that address, directly in the shop", async () => {
    const { tools } = await typedTab({
      frames: { TOP: { origin: SHOP, ancestors: [], field: "frame" }, F1: field("https://pay.example", "number") }
    });
    const ask = (frame: string, shop = SHOP) =>
      tools.execute("s1", { type: "card_frame", tabRef: "tab-1", shop, frame }, undefined);
    expect((await ask("https://pay.example"))?.data).toEqual({ matches: true });
    expect((await ask("https://other.example"))?.data).toEqual({ matches: false });
    expect((await ask("https://pay.example", "https://elsewhere.example"))?.data).toEqual({ matches: false });
  });
});

describe("a page of a card tab is read only when no form control holds the card", () => {
  async function typedWith(
    controls: Record<string, { digits: string[]; frames?: string[] }>,
    ownTargets: string[] = []
  ) {
    const typed = await typedTab({ controls, ownTargets });
    await typed.fill("number");
    const read = () =>
      typed.tools.refuseReadWhileCardInForm(stand(typed.page.tab)).then(
        () => "read",
        (cause: unknown) => errorMessage(cause)
      );
    return { ...typed, read };
  }
  const HELD = "The card is still in the form";

  test("a control holding the number, or the code alone or inside longer digits, refuses the read", async () => {
    for (const digits of [[NUMBER], [`0${NUMBER}9`], [CODE], [`0${CODE}`], [`${CODE}4`]])
      expect(await (await typedWith({ TOP: { digits } })).read()).toContain(HELD);
    expect(await (await typedWith({ TOP: { digits: ["8420", "2026", "44207946"] } })).read()).toBe("read");
  });

  test("every frame is checked: one in the page's process, one with its own target, and one Arden cannot reach", async () => {
    const holding = await typedWith({ TOP: { digits: [], frames: ["F2"] }, F2: { digits: [CODE] } });
    expect(await holding.read()).toContain(HELD);
    const clean = await typedWith({ TOP: { digits: [], frames: ["F2"] }, F2: { digits: [] } });
    expect(await clean.read()).toBe("read");
    const away = await typedWith({ TOP: { digits: [], frames: ["X"] }, X: { digits: [NUMBER] } }, ["X"]);
    expect(await away.read()).toContain(HELD);
    const awayClean = await typedWith({ TOP: { digits: [], frames: ["X"] }, X: { digits: [] } }, ["X"]);
    expect(await awayClean.read()).toBe("read");
    const unreachable = await typedWith({ TOP: { digits: [], frames: ["U"] } });
    expect(await unreachable.read()).toContain(HELD);
  });

  test("a form that unmounts without navigating lets the read through, as does a page that moved on", async () => {
    const controls: Record<string, { digits: string[]; frames?: string[] }> = { TOP: { digits: [NUMBER, CODE] } };
    const typed = await typedWith(controls);
    expect(await typed.read()).toContain(HELD);
    controls["TOP"] = { digits: [] };
    expect(await typed.read()).toBe("read");
  });

  test("a tab with no debugger to check is refused; a tab no card was typed in is read without a check", async () => {
    const typed = await typedWith({ TOP: { digits: [] } });
    Object.assign(typed.page.guest, { debugger: { isAttached: () => false, sendCommand: async () => ({}) } });
    expect(await typed.read()).toContain(HELD);
    const plain = fakeTab({ frames: {} });
    const tools = createSiteSecretTools({
      manager: stand({ listTabs: () => [] }),
      adapter: stand({ execute: async () => ({ success: true }) }),
      siteSecrets: () => null,
      requireTab: () => stand(plain.tab),
      tabOrigin: () => SHOP,
      onTypedSecret: () => {}
    });
    await tools.refuseReadWhileCardInForm(stand(plain.tab));
  });
});

describe("the password fill", () => {
  function passwordTools(top: Record<string, unknown>) {
    const page = fakeTab({ frames: { TOP: top } });
    const tools = createSiteSecretTools({
      manager: stand({ listTabs: () => [] }),
      adapter: stand({ execute: async () => ({ success: true }) }),
      siteSecrets: () =>
        stand({
          resolve: async () => "correct-horse-battery",
          names: async () => ["password"],
          values: async () => ["correct-horse-battery"],
          list: async () => []
        }),
      requireTab: () => stand(page.tab),
      tabOrigin: () => SHOP,
      onTypedSecret: () => {}
    });
    const fill = () =>
      tools.execute(
        "s1",
        {
          type: "act",
          tabRef: "tab-1",
          profileRef: "default",
          origin: SHOP,
          expectedRevision: 0,
          action: "fill",
          target: { nodeRef: "@e2", exact: false },
          secret: "password"
        },
        undefined
      );
    return { page, fill };
  }

  test("checks the field in the private world, with the same rules as before", async () => {
    const typedIn = passwordTools({ origin: SHOP, ancestors: [], field: "input", password: true });
    await typedIn.fill();
    expect(typedIn.page.typed).toEqual([{ text: "correct-horse-battery", session: undefined }]);
    expect(typedIn.page.mainWorldReads).toBe(0);
    const text = passwordTools({ origin: SHOP, ancestors: [], field: "input", password: false, kind: "number" });
    await expect(text.fill()).rejects.toThrow("only into a password field");
    const frame = passwordTools({ origin: SHOP, ancestors: [], field: "frame" });
    await expect(frame.fill()).rejects.toThrow("embedded frame");
    expect([...text.page.typed, ...frame.page.typed]).toEqual([]);
  });
});

describe("the card-tab gate: default deny, one table", () => {
  test("every browser operation and every action has an entry, so a new one cannot ship without a decision", () => {
    expect([...gate.OPERATION_TYPES].sort()).toEqual(Object.keys(gate.OPERATION_RULES).sort());
    expect([...gate.ACTIONS].sort()).toEqual(Object.keys(gate.ACT_RULES).sort());
  });

  const TAB = "browser-tab-1";
  const base = { tabRef: TAB, profileRef: "default", origin: SHOP, expectedRevision: 3 };
  const allowed = [
    { type: "snapshot", tabRef: TAB, mode: "interactive", maxChars: 16_000 },
    { type: "snapshot", tabRef: TAB, mode: "text", maxChars: 16_000 },
    { type: "act", ...base, action: "click", target: { nodeRef: "@e2", exact: false } },
    { type: "act", ...base, action: "press", value: "Enter" },
    { type: "act", ...base, action: "press", value: "Tab" },
    { type: "act", ...base, action: "press", value: "Escape" },
    { type: "act", ...base, action: "scroll", direction: "down" },
    { type: "card_checkout", ...base, card: "c".repeat(24), fields: [{ nodeRef: "@e6", field: "security_code" }], payRef: "@e9" },
    { type: "wait", tabRef: TAB, condition: "time", value: "500", timeoutMs: 1_000 },
    { type: "wait", tabRef: TAB, condition: "load", value: "load", timeoutMs: 1_000 },
    { type: "wait", tabRef: TAB, condition: "url", value: "**/thanks", timeoutMs: 1_000 },
    { type: "close", tabRef: TAB },
    { type: "card_frame", tabRef: TAB, shop: SHOP, frame: STRIPE }
  ];
  const refused = [
    // The reviewer's oracle: a selector that answers yes or no about a typed value.
    { type: "wait", tabRef: TAB, condition: "element", value: 'input[autocomplete=cc-csc][value^="7"]', timeoutMs: 300 },
    { type: "snapshot", tabRef: TAB, mode: "interactive", scope: 'input[value="737"]', maxChars: 16_000 },
    // The same oracle under the name of a wait for a time or a load: the value is a selector.
    { type: "wait", tabRef: TAB, condition: "time", value: 'input[autocomplete=cc-csc][value^="7"]', timeoutMs: 300 },
    { type: "wait", tabRef: TAB, condition: "time", value: "500 ", timeoutMs: 300 },
    { type: "wait", tabRef: TAB, condition: "time", value: "", timeoutMs: 300 },
    { type: "wait", tabRef: TAB, condition: "load", value: 'input[value^="7"]', timeoutMs: 300 },
    { type: "wait", tabRef: TAB, condition: "text", value: "737", timeoutMs: 300 },
    { type: "wait", tabRef: TAB, condition: "download", timeoutMs: 300 },
    { type: "open", url: `${SHOP}/#000.001.737`, disposition: "current", tabRef: TAB, profileRef: "default" },
    { type: "screenshot", tabRef: TAB, annotated: false },
    { type: "target", tabRef: TAB, nodeRef: "@e6" },
    { type: "upload", ...base, nodeRef: "@e6", files: ["/tmp/x"] },
    { type: "act", ...base, action: "click", target: { kind: "text", value: "737", exact: true } },
    { type: "act", ...base, action: "press", value: "1" },
    { type: "act", ...base, action: "press", value: "Digit1" },
    { type: "act", ...base, action: "fill", target: { nodeRef: "@e3", exact: false }, value: "alex@example.com" },
    { type: "act", ...base, action: "type", target: { nodeRef: "@e3", exact: false }, value: "x" },
    { type: "act", ...base, action: "select", target: { nodeRef: "@e3", exact: false }, values: ["GB"] },
    { type: "act", ...base, action: "fill", target: { nodeRef: "@e3", exact: false }, secret: "password" },
    { type: "act", ...base, action: "hover", target: { nodeRef: "@e3", exact: false } },
    { type: "pointer", tabRef: TAB }
  ];

  test("the table: what may run in a card tab, and what may not", () => {
    for (const operation of allowed) expect(() => gate.passGate(stand(operation))).not.toThrow();
    for (const operation of refused)
      expect(() => gate.passGate(stand(operation))).toThrow("Arden typed a card in this tab");
  });

  test("the reviewer's selector oracle, sent to Arden's own tool host for a card tab, is refused before the page is asked", async () => {
    const asked: string[] = [];
    const cardTab = { id: TAB, cardTyped: true };
    const host = toolHost.createBrowserToolHost({
      manager: stand({
        requireTab: (ref: string) => {
          if (ref !== TAB) throw new Error("no tab");
          return cardTab;
        },
        hasSessionTab: () => true,
        listTabs: () => []
      }),
      adapter: stand({
        execute: async (_tab: string, command: string) => {
          asked.push(command);
          return { success: true };
        },
        release: () => {}
      })
    });
    let answers = 0;
    for (const digit of "0123456789") {
      const answer = await host
        .execute({
          sessionId: "s1",
          operation: {
            type: "wait",
            tabRef: TAB,
            condition: "element",
            value: `input[autocomplete=cc-csc][value^="${digit}"]`,
            timeoutMs: 300
          }
        })
        .then(
          () => "answered",
          (cause: unknown) => errorMessage(cause)
        );
      expect(answer).toContain("Arden typed a card in this tab");
      answers += answer === "answered" ? 1 : 0;
    }
    const scoped = await host
      .execute({
        sessionId: "s1",
        operation: { type: "snapshot", tabRef: TAB, mode: "interactive", scope: 'input[value^="7"]', maxChars: 16_000 }
      })
      .catch((cause: unknown) => errorMessage(cause));
    expect(String(scoped)).toContain("Arden typed a card in this tab");
    expect(answers).toBe(0);
    expect(asked).toEqual([]);
  });

  test("a wait for a time or a load cannot carry a selector, in a card tab or any other tab", async () => {
    for (const cardTyped of [true, false]) {
      const asked: string[] = [];
      const tab = { id: TAB, cardTyped };
      const host = toolHost.createBrowserToolHost({
        manager: stand({
          requireTab: (ref: string) => {
            if (ref !== TAB) throw new Error("no tab");
            return tab;
          },
          hasSessionTab: () => true,
          listTabs: () => []
        }),
        adapter: stand({
          execute: async (_tab: string, command: string) => {
            asked.push(command);
            return { success: true };
          },
          release: () => {}
        })
      });
      const attempts = [
        { condition: "time", value: 'input[autocomplete=cc-csc][value^="7"]' },
        { condition: "time", value: "300; input" },
        { condition: "time", value: "-1" },
        { condition: "load", value: 'input[autocomplete=cc-number][value^="4"]' }
      ];
      for (const attempt of attempts) {
        const answer = await host
          .execute({
            sessionId: "s1",
            operation: { type: "wait", tabRef: TAB, timeoutMs: 300, ...attempt }
          })
          .then(
            () => "answered",
            (cause: unknown) => errorMessage(cause)
          );
        expect(answer).not.toBe("answered");
      }
      expect(asked).toEqual([]);
    }
  });
});
