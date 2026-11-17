// Run: bun test (from apps/desktop). Payment cards: the store (electron/vault-cards.cjs), what the
// engine's broker lists, the payment approval with Touch ID and its window
// (electron/vault-card-pay.cjs), the payment-frame rule case by case and the guarded fill
// (electron/browser-card-fill.cjs), and the handover of the tab to the owner before the first
// character of the card: no connection (electron/browser-cdp-bridge.cjs), no agent-browser
// process (electron/agent-browser-adapter.cjs), one refusal (electron/browser-card-gate.cjs).
import { errorMessage } from "@arden-hq/std/errors";
import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

const { createVaultCards } = await import("../electron/vault-cards.cjs");
const { createSiteSecrets } = await import("../electron/site-secrets.cjs");
const { createVaultHost } = await import("../electron/vault-host.cjs");
const pay = await import("../electron/vault-card-pay.cjs");
const profile = await import("../electron/ephemeral-profile.cjs");
const { expiryTyped } = await import("../electron/browser-card-fill.cjs");
const { createSiteSecretTools } = await import("../electron/browser-secret-fill.cjs");
const gate = await import("../electron/browser-card-gate.cjs");
const toolHost = await import("../electron/browser-tool-host.cjs");
const bridgeModule = await import("../electron/browser-cdp-bridge.cjs");
const { AgentBrowserAdapter } = await import("../electron/agent-browser-adapter.cjs");
const { BrowserManager } = await import("../electron/browser-manager.cjs");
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

type FakeElement = { frame: string; facts: Record<string, unknown>; node: number };

/**
 * A browser tab whose page answers the debugger: elements by the agent's ref, each in a frame
 * ("TOP" or a frame id), with the facts the private world reads about it and the node id the
 * browser gives it. The agent's browser tool (a click or focus by ref) moves the focus while the
 * tab is not handed over; after the handover only Arden's own mouse clicks move it.
 */
function fakeTab(options: {
  elements: Record<string, FakeElement>;
  url?: string;
  /** What the top page says when the focus is in a frame. */
  top?: Record<string, unknown>;
  /** After the handover: what a kept element says when read again (the page changed). */
  later?: Record<string, Record<string, unknown>>;
  /** After the handover: the element that takes the focus when Arden clicks. */
  stolenBy?: string;
  /** The typed text does not land in the checked element. */
  steal?: boolean;
  /** Elements a click would not land on (something is drawn over them). */
  covered?: string[];
  /** Elements gone after the handover. */
  gone?: string[];
  /** Once a field is typed, the page moves the focus on to its next input (Stripe's frames do). */
  movesOn?: boolean;
  /** The page starts to go elsewhere right after this many fields are typed. */
  leavesAfter?: number;
  oopif?: boolean;
}) {
  const typed: Array<{ text: string; session: string | undefined }> = [];
  const log: string[] = [];
  let attached = 0;
  let mark: unknown;
  let focused: string | undefined;
  let lastSpot: string | undefined;
  let handedOver = false;
  let active = 1;
  let page = 1;
  const entries = [`${SHOP}/cart`, options.url ?? `${SHOP}/checkout`];
  const elements = options.elements;
  const frameOfFocus = () => (focused === undefined ? undefined : elements[focused]?.frame);
  const factsOf = (ref: string) =>
    (handedOver ? options.later?.[ref] : undefined) ?? elements[ref]?.facts ?? { field: "none" };
  const none = { origin: SHOP, ancestors: [], field: "none" };
  const parse = (objectId: unknown) => {
    const text = String(objectId);
    if (!text.startsWith(`page${page}:`)) throw new Error("Cannot find context");
    return text.slice(`page${page}:`.length);
  };
  const sendCommand = async (method: string, params: Record<string, unknown> = {}, session?: string) => {
    const context = String(params.contextId ?? params.executionContextId ?? "");
    switch (method) {
      case "Page.getFrameTree":
        return { frameTree: { frame: { id: "TOP" } } };
      case "Page.createIsolatedWorld":
        return { executionContextId: params.frameId };
      case "Runtime.evaluate": {
        const expression = String(params.expression);
        if (expression === "1") return { result: { value: 1 } };
        const inFrame = frameOfFocus();
        if (expression.includes("AUTOCOMPLETE")) {
          if (focused !== undefined && inFrame === context) return { result: { value: factsOf(focused) } };
          if (context === "TOP" && inFrame !== undefined)
            return { result: { value: options.top ?? { origin: SHOP, ancestors: [], field: "frame" } } };
          return { result: { value: none } };
        }
        if (focused !== undefined && inFrame === context) return { result: { objectId: `page${page}:${focused}` } };
        return { result: { objectId: `page${page}:owner:${inFrame ?? "none"}` } };
      }
      case "Runtime.callFunctionOn": {
        const ref = parse(params.objectId);
        const declaration = String(params.functionDeclaration);
        if (declaration.includes("focused:"))
          return {
            result: {
              value: {
                focused: focused === ref && options.steal !== true && options.movesOn !== true,
                movedOn: options.movesOn === true,
                value: typed.at(-1)?.text ?? ""
              }
            }
          };
        if (declaration.includes("AUTOCOMPLETE")) return { result: { value: factsOf(ref) } };
        if (declaration.includes("scrollIntoView")) {
          if (!ref.startsWith("owner:")) lastSpot = ref;
          return { result: { value: { x: 5, y: 5, lands: !(options.covered ?? []).includes(ref) } } };
        }
        if (declaration.includes("getComputedStyle")) return { result: { value: { x: 15, y: 15, lands: true } } };
        throw new Error(`unexpected function ${declaration.slice(0, 40)}`);
      }
      case "DOM.describeNode": {
        const ref = parse(params.objectId);
        if (ref.startsWith("owner:")) return { node: { frameId: ref.slice(6), backendNodeId: 900 } };
        return { node: { frameId: elements[ref]?.frame, backendNodeId: elements[ref]?.node } };
      }
      case "DOM.resolveNode": {
        if (params.backendNodeId === 900) return { object: { objectId: `page${page}:owner:frame` } };
        const ref = Object.keys(elements).find(
          (key) => elements[key]?.node === params.backendNodeId && elements[key]?.frame === context
        );
        if (ref === undefined || (handedOver && (options.gone ?? []).includes(ref)))
          throw new Error("No node with given id found");
        return { object: { objectId: `page${page}:${ref}` } };
      }
      case "DOM.getFrameOwner":
        return { backendNodeId: 900 };
      case "Target.attachToTarget":
        if (!options.oopif) throw new Error("No target with given id found");
        attached += 1;
        return { sessionId: "S1" };
      case "Input.dispatchMouseEvent":
        log.push(`mouse ${String(params.type)}`);
        if (params.type === "mousePressed") focused = handedOver ? (options.stolenBy ?? lastSpot) : lastSpot;
        return {};
      case "Input.insertText":
        log.push("insertText");
        typed.push({ text: String(params.text), session });
        if (typed.length === options.leavesAfter)
          guest.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
        return {};
    }
    throw new Error(`unexpected ${method}`);
  };
  const guest = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    getURL: () => entries[active] ?? "",
    getTitle: () => "Checkout",
    debugger: { isAttached: () => true, attach: () => {}, sendCommand },
    executeJavaScriptInIsolatedWorld: async (_world: number, [{ code }]: Array<{ code: string }>) => {
      if (code.includes("=")) mark = code.slice(code.indexOf("=") + 1).trim().replace(/;$/, "").replace(/"/g, "");
      return mark;
    }
  });
  let shop: string | null = null;
  const opener: string | null = null;
  const tab = {
    id: "tab-1",
    profileId: "default",
    ownership: "agent",
    revision: 0,
    openerTabId: opener,
    get cardShop() {
      return shop;
    },
    /** Arden hands the tab over: from here the agent's browser tool has no connection. */
    set cardShop(value: string | null) {
      shop = value;
      handedOver = true;
      log.push("handOver");
    },
    sleeping: null,
    viewScale: 1,
    guest
  };
  return {
    tab,
    guest,
    typed,
    log,
    get attached() {
      return attached;
    },
    /** The agent's browser tool: works only while the tab is not handed over. */
    adapter: {
      execute: async (_tab: string, command: string, args: string[]) => {
        if (handedOver) throw new Error("no connection to this tab");
        log.push(`${command} ${args[0]}`);
        focused = args[0];
        return { success: true };
      },
      endSession: async () => void log.push("endSession"),
      release: () => {}
    },
    navigate: (next: string) => {
      entries.splice(active + 1, entries.length, next);
      active += 1;
      page += 1;
      mark = undefined;
      guest.emit("did-navigate", {}, next);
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

const PAY = { frame: "TOP", facts: { origin: SHOP, ancestors: [], field: "other" }, node: 9 };
/** A card field on the shop's own page. */
const onPage = (kind: string, node = 3): FakeElement => ({ frame: "TOP", facts: field(SHOP, kind, []), node });
/** A card field in frame F1 from `origin`. */
const inFrame = (origin: string, kind: string, node = 3, ancestors = [SHOP]): FakeElement => ({
  frame: "F1",
  facts: field(origin, kind, ancestors),
  node
});

const grantOf = (extra: Partial<{ place: string; allowed: string[] }> = {}) => ({
  cardId: "c".repeat(24),
  origin: SHOP,
  expiresAt: Number.POSITIVE_INFINITY,
  place: extra.place,
  allowedFrames: new Set(extra.allowed ?? []),
  title: "Visa ending 4242",
  amount: "$84.20"
});

/**
 * A saved card and the real secret tools on a fake page: `run` checks out with the given card
 * fields (ref, field) and the Pay button @e9.
 */
async function paying(
  page: ReturnType<typeof fakeTab>,
  grant = grantOf(),
  options: {
    grantFor?: () => ReturnType<typeof grantOf> | undefined;
    endSession?: () => Promise<void>;
    /** Other tabs: their opener, and the address their page is on. */
    others?: Record<string, { openerTabId: string | null; url: string; closed?: boolean }>;
  } = {}
) {
  const others = Object.fromEntries(
    Object.entries(options.others ?? {}).map(([ref, other]) => [
      ref,
      {
        id: ref,
        openerTabId: other.openerTabId,
        guest: { isDestroyed: () => other.closed === true, getURL: () => other.url }
      }
    ])
  );
  const cards = cardsOn();
  await cards.add({ ...VISA, expiry: "08/40" });
  const [saved] = await cards.list();
  const cardId = saved?.id ?? "";
  grant.cardId = cardId;
  const tools = createSiteSecretTools({
    manager: stand({
      listTabs: () => ["tab-1", ...Object.keys(others)].map((ref) => ({ tab_ref: ref })),
      requireTab: (ref: string) => (ref === "tab-1" ? page.tab : others[ref]),
      selectTab: () => {}
    }),
    adapter: stand({ ...page.adapter, ...(options.endSession ? { endSession: options.endSession } : {}) }),
    siteSecrets: () => null,
    requireTab: () => stand(page.tab),
    tabOrigin: () => new URL(page.guest.getURL()).origin,
    onTypedSecret: () => {},
    cardPayments: () => ({
      grantFor:
        options.grantFor ??
        ((_guest: unknown, origin: string, id: string) => (origin === SHOP && id === cardId ? grant : undefined)),
      resolveCard: (id: string) => cards.resolve(id)
    })
  });
  const run = (fields: Array<[string, "number" | "expiry" | "security_code" | "name"]>) =>
    tools
      .execute(
        "s1",
        {
          type: "card_checkout",
          tabRef: "tab-1",
          profileRef: "default",
          origin: SHOP,
          expectedRevision: page.tab.revision,
          card: cardId,
          fields: fields.map(([nodeRef, requested]) => ({ nodeRef, field: requested })),
          payRef: "@e9"
        },
        undefined
      )
      .then(
        (output) => stand<{ result: string }>(output).result,
        (cause: unknown) => `refused: ${errorMessage(cause)}`
      );
  return { tools, run, grant };
}

/** One card field typed through a whole checkout; what the checkout answered. */
async function fillInto(page: ReturnType<typeof fakeTab>, requested: "number" | "security_code" | "name", grant = grantOf()) {
  const { run } = await paying(page, grant);
  return run([["@e3", requested]]);
}

/** After the handover with nothing typed: the tab is the user's now. */
const UNTYPED =
  "refused: Arden typed nothing of the card, but the tab now belongs to the user: Arden cannot read or use it any more. Ask the user to finish the payment in that tab, or open the checkout address in a new tab and ask with vault_pay again.";
/** After the handover with typing started. */
const UNCONFIRMED =
  "refused: Arden started typing the card but could not confirm it. The tab now belongs to the user; ask them what it shows.";

const PAID =
  "Arden typed the card and clicked Pay on booking.example. Arden cannot read or use that tab any more. The user sees it in the browser. Ask the user whether the payment went through, and what the shop says if it asks for anything more (for example a code from the bank).";

describe("payment frames: the 6a rule, case by case", () => {
  test("a card field on the shop's own page is typed there", async () => {
    const page = fakeTab({ elements: { "@e3": onPage("number"), "@e9": PAY } });
    expect(await fillInto(page, "number")).toBe(PAID);
    expect(page.typed).toEqual([{ text: NUMBER, session: undefined }]);
  });

  test("a payment company's frame directly in the shop's page gets it through the frame's own session", async () => {
    const page = fakeTab({ oopif: true, elements: { "@e3": inFrame(STRIPE, "number"), "@e9": PAY } });
    expect(await fillInto(page, "number")).toBe(PAID);
    expect(page.typed).toEqual([{ text: NUMBER, session: "S1" }]);
    // Kept and reused from the check before the handover to the typing after it.
    expect(page.attached).toBe(1);
  });

  // Each refusal comes before the handover: nothing typed, and the tab is still the agent's.
  const refusedBefore = (page: ReturnType<typeof fakeTab>) => {
    expect(page.typed).toEqual([]);
    expect(page.log).not.toContain("handOver");
  };

  test("1. the page must be the approved shop", async () => {
    const page = fakeTab({
      url: "https://evil.example/",
      elements: { "@e3": { frame: "TOP", facts: field("https://evil.example", "number", []), node: 3 }, "@e9": PAY }
    });
    expect(await fillInto(page, "number")).toContain("no longer");
    refusedBefore(page);
  });

  test("2a. the frame must be https (or on this Mac)", async () => {
    const page = fakeTab({ oopif: true, elements: { "@e3": inFrame("http://pay.example", "number"), "@e9": PAY } });
    expect(await fillInto(page, "number", grantOf({ allowed: ["http://pay.example"] }))).toContain("https");
    refusedBefore(page);
  });

  test("2b. the frame must sit directly in the shop's page", async () => {
    const page = fakeTab({ oopif: true, elements: { "@e3": inFrame(STRIPE, "number", 3, [STRIPE, SHOP]), "@e9": PAY } });
    expect(await fillInto(page, "number")).toContain("directly");
    const other = fakeTab({ oopif: true, elements: { "@e3": inFrame(STRIPE, "number", 3, ["https://ads.example"]), "@e9": PAY } });
    expect(await fillInto(other, "number")).toContain("directly");
    refusedBefore(page);
    refusedBefore(other);
  });

  test("2c. a frame inside another frame is one level too deep", async () => {
    const page = fakeTab({
      oopif: true,
      elements: { "@e3": { frame: "F1", facts: { origin: STRIPE, ancestors: [SHOP], field: "frame" }, node: 3 }, "@e9": PAY }
    });
    expect(await fillInto(page, "number")).toContain("within another frame");
    refusedBefore(page);
  });

  test("3. the focused field must say it is the card field named", async () => {
    const other = fakeTab({
      oopif: true,
      elements: { "@e3": { frame: "F1", facts: { origin: STRIPE, ancestors: [SHOP], field: "other" }, node: 3 }, "@e9": PAY }
    });
    expect(await fillInto(other, "number")).toContain("card field");
    const code = fakeTab({ oopif: true, elements: { "@e3": inFrame(STRIPE, "csc"), "@e9": PAY } });
    expect(await fillInto(code, "number")).toContain("card field");
    refusedBefore(other);
    refusedBefore(code);
  });

  test("4. an unknown payment company needs the owner's Allow once", async () => {
    const page = fakeTab({ oopif: true, elements: { "@e3": inFrame("https://pay.example", "number"), "@e9": PAY } });
    expect(await fillInto(page, "number")).toContain(
      "frame from https://pay.example, which is not a payment company Arden knows"
    );
    refusedBefore(page);
    const allowed = fakeTab({ oopif: true, elements: { "@e3": inFrame("https://pay.example", "number"), "@e9": PAY } });
    expect(await fillInto(allowed, "number", grantOf({ allowed: ["https://pay.example"] }))).toBe(PAID);
  });

  test("5. number and code go to one address; the expiry and the name to that address or the shop's own page", async () => {
    // Number and code in different places: refused before anything is typed.
    const split = fakeTab({
      oopif: true,
      elements: { "@e3": inFrame(STRIPE, "number"), "@e4": onPage("csc", 4), "@e9": PAY }
    });
    const { run } = await paying(split);
    expect(await run([["@e3", "number"], ["@e4", "security_code"]])).toContain("same place");
    refusedBefore(split);
    // Cybersource Microform: number and code in its frames, the expiry on the shop's page; in any order.
    const microform = fakeTab({
      oopif: true,
      elements: {
        "@e3": inFrame(STRIPE, "number"),
        "@e4": inFrame(STRIPE, "csc", 4),
        "@e5": onPage("exp", 5),
        "@e9": PAY
      }
    });
    const paid = await paying(microform);
    expect(await paid.run([["@e5", "expiry"], ["@e3", "number"], ["@e4", "security_code"]])).toBe(PAID);
    expect(paid.grant.place).toBe(STRIPE);
    expect(microform.typed.map((typed) => typed.text)).toEqual(["08/40", NUMBER, CODE]);
    // The expiry in a frame of a third address: refused, though that address is allowed.
    const third = fakeTab({
      oopif: true,
      elements: {
        "@e3": inFrame(STRIPE, "number"),
        "@e5": { frame: "F2", facts: field("https://pay.example", "exp"), node: 5 },
        "@e9": PAY
      }
    });
    const thirdRun = await paying(third, grantOf({ allowed: ["https://pay.example"] }));
    expect(await thirdRun.run([["@e3", "number"], ["@e5", "expiry"]])).toContain("same place");
    refusedBefore(third);
    // The name may go to the shop's own page.
    const named = fakeTab({
      oopif: true,
      elements: { "@e3": inFrame(STRIPE, "number"), "@e4": onPage("name", 4), "@e9": PAY }
    });
    const namedRun = await paying(named);
    expect(await namedRun.run([["@e3", "number"], ["@e4", "name"]])).toBe(PAID);
    expect(named.typed.map((typed) => typed.text)).toEqual([NUMBER, "Alex Morgan"]);
  });

  test("a same-site frame (no target of its own) is checked and typed through the page", async () => {
    const page = fakeTab({ elements: { "@e3": inFrame(SHOP, "number"), "@e9": PAY } });
    expect(await fillInto(page, "number")).toContain("not a payment company");
    const allowed = fakeTab({ elements: { "@e3": inFrame(SHOP, "number"), "@e9": PAY } });
    expect(await fillInto(allowed, "number", grantOf({ allowed: [SHOP] }))).toBe(PAID);
    expect(allowed.typed).toEqual([{ text: NUMBER, session: undefined }]);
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
    const page = fakeTab({ elements: {} });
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

describe("the handover, before the first character of the card", () => {
  test("the agent's connection and its agent-browser process are gone before anything is typed; Arden alone types and clicks Pay", async () => {
    const page = fakeTab({
      oopif: true,
      elements: { "@e3": inFrame(STRIPE, "number"), "@e4": inFrame(STRIPE, "csc", 4), "@e9": PAY }
    });
    const { run } = await paying(page);
    expect(await run([["@e3", "number"], ["@e4", "security_code"]])).toBe(PAID);
    const at = (entry: string) => page.log.indexOf(entry);
    expect(page.log.slice(0, 5)).toEqual(["click @e3", "click @e4", "focus @e9", "handOver", "endSession"]);
    expect(at("endSession")).toBeLessThan(at("insertText"));
    // After the handover nothing goes through the agent's browser tool: only Arden's own clicks.
    expect(page.log.slice(at("handOver") + 1).filter((entry) => !/^(endSession|insertText|mouse )/.test(entry))).toEqual([]);
    expect(page.log.filter((entry) => entry === "mouse mousePressed")).toHaveLength(3);
    expect(page.typed.map((typed) => typed.text)).toEqual([NUMBER, CODE]);
    expect(page.tab.cardShop).toBe(SHOP);
  });

  test("a kept field that changed, moved or is covered after the handover gets nothing", async () => {
    for (const change of [
      { later: { "@e3": field("https://evil.example", "number") } },
      { later: { "@e3": field(STRIPE, "csc") } },
      { stolenBy: "@e4" },
      { covered: ["@e3"] },
      { gone: ["@e3"] }
    ]) {
      const page = fakeTab({
        oopif: true,
        elements: { "@e3": inFrame(STRIPE, "number"), "@e4": inFrame(STRIPE, "number", 4), "@e9": PAY },
        ...change
      });
      expect(await fillInto(page, "number")).toBe(UNTYPED);
      expect(page.typed).toEqual([]);
      expect(page.tab.cardShop).toBe(SHOP);
    }
  });

  test("each way a checkout ends says what is true: before the handover the tab is still the agent's; after it, typed or not", async () => {
    // Refused before the handover: nothing typed, the tab is still the agent's, take a fresh snapshot.
    const before = fakeTab({ elements: { "@e3": onPage("csc"), "@e9": PAY } });
    const refused = await fillInto(before, "number");
    expect(refused).toContain("nothing was typed");
    expect(before.tab.cardShop).toBeNull();
    // Handed over, then nothing typed (the field changed): the tab is the user's.
    const untyped = fakeTab({ elements: { "@e3": onPage("number"), "@e9": PAY }, gone: ["@e3"] });
    expect(await fillInto(untyped, "number")).toBe(UNTYPED);
    expect(untyped.typed).toEqual([]);
    // Handed over, the first field typed, the second failed: typing started, and no "nothing was typed".
    const half = fakeTab({ elements: { "@e3": onPage("number"), "@e4": onPage("csc", 4), "@e9": PAY }, gone: ["@e4"] });
    const { run } = await paying(half);
    expect(await run([["@e3", "number"], ["@e4", "security_code"]])).toBe(UNCONFIRMED);
    expect(half.typed.map((typed) => typed.text)).toEqual([NUMBER]);
    // Typed and Pay gone: unconfirmed too.
    const unpaid = fakeTab({ elements: { "@e3": onPage("number"), "@e9": PAY }, gone: ["@e9"] });
    expect(await fillInto(unpaid, "number")).toBe(UNCONFIRMED);
  });

  test("a card form that moves the focus on to its next field once one is complete is typed (Stripe's frames do)", async () => {
    const page = fakeTab({
      oopif: true,
      movesOn: true,
      elements: { "@e3": inFrame(STRIPE, "number"), "@e4": inFrame(STRIPE, "exp", 4), "@e9": PAY }
    });
    const { run } = await paying(page);
    expect(await run([["@e3", "number"], ["@e4", "expiry"]])).toBe(PAID);
    expect(page.typed.map((typed) => typed.text)).toEqual([NUMBER, "08/40"]);
  });

  test("a navigation of the tab between two fields stops the typing before the next keystroke", async () => {
    const page = fakeTab({
      elements: { "@e3": onPage("number"), "@e4": onPage("csc", 4), "@e9": PAY },
      leavesAfter: 1
    });
    const { run } = await paying(page);
    expect(await run([["@e3", "number"], ["@e4", "security_code"]])).toContain("could not confirm");
    expect(page.typed.map((typed) => typed.text)).toEqual([NUMBER]);
    // Nothing after the first field's text: no second keystroke and no Pay click.
    expect(page.log.slice(page.log.indexOf("insertText") + 1).filter((entry) => entry === "insertText" || entry === "mouse mousePressed")).toEqual([
      "mouse mousePressed"
    ]);
  });

  test("a tab another site can steer is refused before the handover; the shop's own tabs are not a reason", async () => {
    const evil = "https://evil.example";
    for (const others of [
      { opener: { openerTabId: null, url: `${evil}/start` } },
      { child: { openerTabId: "tab-1", url: `${evil}/popup` } }
    ]) {
      const page = fakeTab({ elements: { "@e3": onPage("number"), "@e9": PAY } });
      if ("opener" in others) page.tab.openerTabId = "opener";
      const { run } = await paying(page, grantOf(), { others });
      expect(await run([["@e3", "number"]])).toContain("Open the checkout address in a new tab");
      expect(page.typed).toEqual([]);
      expect(page.log).toEqual([]);
    }
    const page = fakeTab({ elements: { "@e3": onPage("number"), "@e9": PAY } });
    page.tab.openerTabId = "opener";
    const { run } = await paying(page, grantOf(), {
      others: { opener: { openerTabId: null, url: `${SHOP}/cart` }, closed: { openerTabId: "tab-1", url: `${"https://evil.example"}/gone`, closed: true } }
    });
    expect(await run([["@e3", "number"]])).toBe(PAID);
  });

  test("Pay is clicked only when it is still the same element", async () => {
    const page = fakeTab({ elements: { "@e3": onPage("number"), "@e9": PAY }, gone: ["@e9"] });
    expect(await fillInto(page, "number")).toBe(
      "refused: Arden started typing the card but could not confirm it. The tab now belongs to the user; ask them what it shows."
    );
    const covered = fakeTab({ elements: { "@e3": onPage("number"), "@e9": PAY }, covered: ["@e9"] });
    expect(await fillInto(covered, "number")).toContain("could not confirm");
    expect(covered.log.filter((entry) => entry === "mouse mousePressed")).toHaveLength(1);
  });

  test("a Pay ref that takes no focus is refused before the handover", async () => {
    const page = fakeTab({ elements: { "@e3": onPage("number") } });
    expect(await fillInto(page, "number")).toContain("Pay button");
    expect(page.typed).toEqual([]);
    expect(page.log).not.toContain("handOver");
  });

  test("when the agent-browser process cannot be ended, nothing is typed and the tab stays handed over", async () => {
    const page = fakeTab({ elements: { "@e3": onPage("number"), "@e9": PAY } });
    const { run } = await paying(page, grantOf(), {
      endSession: async () => {
        throw new Error("still running");
      }
    });
    expect(await run([["@e3", "number"]])).toBe(UNTYPED);
    expect(page.typed).toEqual([]);
    expect(page.tab.cardShop).toBe(SHOP);
  });

  test("a typed field that cannot be confirmed is reported unknown", async () => {
    const page = fakeTab({ elements: { "@e3": onPage("number"), "@e9": PAY }, steal: true });
    expect(await fillInto(page, "number")).toBe(
      "refused: Arden started typing the card but could not confirm it. The tab now belongs to the user; ask them what it shows."
    );
  });

  test("the approval is checked again right before each field: one that ran out types nothing", async () => {
    const page = fakeTab({ elements: { "@e3": onPage("number"), "@e9": PAY } });
    const grant = grantOf();
    let asked = 0;
    const { run } = await paying(page, grant, { grantFor: () => (asked++ === 0 ? grant : undefined) });
    expect(await run([["@e3", "number"]])).toBe(UNTYPED);
    expect(page.typed).toEqual([]);
  });

  test("the frame card's check: the focused card field is in a frame from that address, directly in the shop", async () => {
    const page = fakeTab({ oopif: true, elements: { "@e3": inFrame("https://pay.example", "number"), "@e9": PAY } });
    const { tools } = await paying(page);
    await page.adapter.execute("tab-1", "click", ["@e3"]);
    const ask = (frame: string, shop = SHOP) =>
      tools.execute("s1", { type: "card_frame", tabRef: "tab-1", shop, frame }, undefined);
    expect((await ask("https://pay.example"))?.data).toEqual({ matches: true });
    expect((await ask("https://other.example"))?.data).toEqual({ matches: false });
    expect((await ask("https://pay.example", "https://elsewhere.example"))?.data).toEqual({ matches: false });
  });

  test("no code path compares the card number or code with tool output", async () => {
    const page = fakeTab({ elements: { "@e3": onPage("number"), "@e9": PAY } });
    const { tools, run } = await paying(page);
    expect(await run([["@e3", "number"]])).toBe(PAID);
    // The sixth review's oracle: a page the agent controls lists guesses; they come back unchanged.
    const guesses = ["4242424242424242", "4242 4242 4242 4241", "4000056655665556", `CVC ${CODE}`].join("\n");
    for (const tabRef of ["tab-1", "browser-tab-9"]) {
      const shown = await tools.redact("s1", tabRef, async () => ({ result: guesses, preview: guesses, data: { text: guesses } }));
      expect(shown).toEqual({ result: guesses, preview: guesses, data: { text: guesses } });
    }
    // Only the store and the typing touch a card's number and security code.
    const electron = path.join(import.meta.dir, "../electron");
    const touching = readdirSync(electron)
      .filter((name) => name.endsWith(".cjs"))
      .filter((name) => /\.(number|securityCode)\b/.test(readFileSync(path.join(electron, name), "utf8").replace(/\.number\(\)|Number\./g, "")))
      .filter((name) => /card|vault/.test(name));
    expect(touching.sort()).toEqual(["browser-card-fill.cjs", "vault-cards.cjs"]);
    const fill = readFileSync(path.join(electron, "browser-card-fill.cjs"), "utf8");
    expect(fill.match(/card\.(number|securityCode)/g)).toEqual(["card.number", "card.securityCode"]);
  });
});

describe("no connection to a handed-over tab", () => {
  /** A web contents whose debugger answers the bridge's own setup. */
  const contents = () => {
    let attached = false;
    const debuggerApi = Object.assign(new EventEmitter(), {
      isAttached: () => attached,
      attach: () => void (attached = true),
      detach: () => void (attached = false),
      sendCommand: async (method: string) =>
        method === "Target.getTargetInfo" ? { targetInfo: { targetId: "T1", type: "page" } } : {}
    });
    return { isDestroyed: () => false, debugger: debuggerApi };
  };

  test("handing over closes the live connection, and none is issued again, by any bridge", async () => {
    const page = contents();
    const connection = await bridgeModule.createCdpBridge().issue(stand(page));
    const port = Number(new URL(connection.url).port);
    const listening = () =>
      new Promise<boolean>((resolve) => {
        const socket = net.connect(port, "127.0.0.1");
        socket.once("connect", () => {
          socket.destroy();
          resolve(true);
        });
        socket.once("error", () => resolve(false));
      });
    expect(await listening()).toBe(true);
    bridgeModule.handOver(page);
    expect(await listening()).toBe(false);
    for (const bridge of [bridgeModule.createCdpBridge(), bridgeModule.createCdpBridge()])
      await expect(bridge.issue(stand(page))).rejects.toThrow("belongs to the user");
    // Another tab is untouched.
    const other = await bridgeModule.createCdpBridge().issue(stand(contents()));
    expect(other.url).toContain("/cdp/");
    other.close();
  });

  test("a connection being made while the tab is handed over never comes out", async () => {
    const page = contents();
    const making = bridgeModule.createCdpBridge().issue(stand(page));
    bridgeModule.handOver(page);
    await expect(making).rejects.toThrow("belongs to the user");
  });

  test("a tab opened from a handed-over tab, and a handed-over tab that wakes, are handed over: no connection for them", async () => {
    /** A page for the manager: the bridge's debugger, and every other Electron method a no-op. */
    const lenient = <T extends object>(target: T) =>
      new Proxy(target, {
        get: (base, property) => (property in base ? Reflect.get(base, property) : () => undefined)
      });
    const managed = () =>
      lenient(Object.assign(new EventEmitter(), contents(), { getURL: () => "about:blank" }));
    const manager = new BrowserManager(
      stand({ createSurface: () => lenient({ contents: managed() }) })
    );
    stand<{ _profiles: Map<string, unknown> }>(manager)._profiles.set("default", {
      id: "default",
      session: { getUserAgent: () => "Arden" }
    });
    const register = (openerTabId: string | null) =>
      stand<{ _registerTab: (input: unknown) => { id: string; cardShop: string | null; guest: unknown } }>(manager)._registerTab({
        profile: stand<{ _profiles: Map<string, unknown> }>(manager)._profiles.get("default"),
        openerTabId,
        select: false
      });
    const shop = register(null);
    const before = register(shop.id);
    gate.handOverTab(shop, SHOP);
    const popup = register(shop.id);
    expect([shop.cardShop, before.cardShop, popup.cardShop]).toEqual([SHOP, null, SHOP]);
    for (const tab of [shop, popup])
      await expect(bridgeModule.createCdpBridge().issue(stand(tab.guest))).rejects.toThrow("belongs to the user");
    const connection = await bridgeModule.createCdpBridge().issue(stand(before.guest));
    connection.close();
    // The pane's Duplicate tab creates the copy from the tab (browser-ipc open, from_tab_ref).
    const duplicate = await manager.createTab({ url: "about:blank", openerTabId: shop.id, select: false });
    expect(duplicate.tab_ref).toBeString();
    const copy = stand<{ cardShop: string | null; guest: unknown }>(manager.requireTab(duplicate.tab_ref));
    expect(copy.cardShop).toBe(SHOP);
    await expect(bridgeModule.createCdpBridge().issue(stand(copy.guest))).rejects.toThrow("belongs to the user");
    // A tab that sleeps and wakes gets a new web contents; it is handed over when it is bound.
    const woken = managed();
    stand<{ _bindGuest: (tab: unknown, page: unknown) => void }>(manager)._bindGuest(shop, woken);
    await expect(bridgeModule.createCdpBridge().issue(stand(woken))).rejects.toThrow("belongs to the user");
  });
});

describe("the tab's agent-browser process", () => {
  test("ends, is confirmed gone, and leaves no file of its session", async () => {
    const folder = mkdtempSync(path.join(tmpdir(), "arden-ab-"));
    const daemon = spawn("sleep", ["60"], { stdio: "ignore" });
    const session = "arden-browser-tab-1-ab12";
    for (const file of ["pid", "sock", "stream", "version", "config", "target"])
      writeFileSync(path.join(folder, `${session}.${file}`), file === "pid" ? String(daemon.pid) : "x");
    writeFileSync(path.join(folder, "arden-browser-tab-12-ab12.target"), "another tab's");
    const asked: string[][] = [];
    const released: string[] = [];
    const adapter = new AgentBrowserAdapter({
      binaryPath: "/bin/agent-browser",
      browserManager: stand({}),
      userDataPath: folder,
      sessionFolder: folder,
      // The CLI's close does not end it here, so Arden kills it.
      execFileImpl: async (_file, args) => {
        asked.push(args);
        return { stdout: "{}", stderr: "" };
      }
    });
    stand<{ release: (tabRef: string) => void }>(adapter).release = (tabRef: string) => void released.push(tabRef);
    await adapter.endSession("browser-tab-1-ab12");
    expect(released).toEqual(["browser-tab-1-ab12"]);
    expect(asked).toEqual([["--json", "--session", session, "close"]]);
    expect(daemon.exitCode !== null || daemon.signalCode !== null || !isRunning(daemon.pid ?? 0)).toBe(true);
    expect(readdirSync(folder)).toEqual(["arden-browser-tab-12-ab12.target"]);
  });

  test("Arden's policy lets the CLI close a session, and the agent still cannot send close", async () => {
    const folder = mkdtempSync(path.join(tmpdir(), "arden-ab-"));
    const adapter = new AgentBrowserAdapter({
      binaryPath: "/bin/agent-browser",
      browserManager: stand({ requireTab: () => ({ ownership: "agent" }) }),
      userDataPath: folder
    });
    await adapter.initialize();
    const policy = JSON.parse(readFileSync(path.join(folder, "browser", "agent-browser-policy.json"), "utf8"));
    expect(policy.allow).toContain("close");
    // No script, ever: docs/vault/wait-fn-check.mjs runs this against the shipped binary.
    expect(policy.default).toBe("deny");
    for (const script of ["eval", "evaluate", "waitforfunction", "addinitscript", "batch"])
      expect(policy.allow).not.toContain(script);
    await expect(adapter.execute("tab-1", "close")).rejects.toThrow("not allowed");
  });
});

function isRunning(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("the password fill", () => {
  function passwordTools(top: Record<string, unknown>, movesOn = false) {
    const page = fakeTab({ elements: { "@e2": { frame: "TOP", facts: top, node: 2 } }, movesOn });
    const tools = createSiteSecretTools({
      manager: stand({ listTabs: () => [] }),
      adapter: stand(page.adapter),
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
    return { page, tools, fill };
  }

  test("checks the field in the private world, with the same rules as before", async () => {
    const typedIn = passwordTools({ origin: SHOP, ancestors: [], field: "input", password: true });
    await typedIn.fill();
    expect(typedIn.page.typed).toEqual([{ text: "correct-horse-battery", session: undefined }]);
    const text = passwordTools({ origin: SHOP, ancestors: [], field: "input", password: false, kind: "number" });
    await expect(text.fill()).rejects.toThrow("only into a password field");
    const frame = passwordTools({ origin: SHOP, ancestors: [], field: "frame" });
    await expect(frame.fill()).rejects.toThrow("embedded frame");
    expect([...text.page.typed, ...frame.page.typed]).toEqual([]);
  });

  test("a password field must still have the focus after typing: moving on is for card forms only", async () => {
    const moved = passwordTools({ origin: SHOP, ancestors: [], field: "input", password: true }, true);
    await expect(moved.fill()).rejects.toThrow("could not confirm");
  });

  test("a typed password is scrubbed from a page read before it is cut to size", async () => {
    const { page, tools, fill } = passwordTools({ origin: SHOP, ancestors: [], field: "input", password: true });
    await fill();
    expect(tools.scrubPage(stand(page.tab), { snapshot: `${"x".repeat(990)}correct-horse-battery` })).toEqual({
      snapshot: `${"x".repeat(990)}[saved secret]`
    });
  });
});

describe("a tab handed over to the owner", () => {
  const TAB = "browser-tab-1";
  const base = { tabRef: TAB, profileRef: "default", origin: SHOP, expectedRevision: 3 };
  const every = [
    { type: "snapshot", tabRef: TAB, mode: "interactive", maxChars: 16_000 },
    { type: "snapshot", tabRef: TAB, mode: "text", maxChars: 16_000 },
    { type: "snapshot", tabRef: TAB, mode: "interactive", scope: 'input[value="737"]', maxChars: 16_000 },
    { type: "act", ...base, action: "click", target: { nodeRef: "@e2", exact: false } },
    { type: "act", ...base, action: "press", value: "Enter" },
    { type: "act", ...base, action: "fill", target: { nodeRef: "@e3", exact: false }, value: "alex@example.com" },
    { type: "act", ...base, action: "fill", target: { nodeRef: "@e3", exact: false }, secret: "password" },
    { type: "card_checkout", ...base, card: "c".repeat(24), fields: [{ nodeRef: "@e6", field: "security_code" }], payRef: "@e9" },
    { type: "card_frame", tabRef: TAB, shop: SHOP, frame: STRIPE },
    { type: "wait", tabRef: TAB, condition: "element", value: 'input[autocomplete=cc-csc][value^="7"]', timeoutMs: 300 },
    { type: "wait", tabRef: TAB, condition: "url", value: "**cvc=1*", timeoutMs: 300 },
    { type: "wait", tabRef: TAB, condition: "time", value: "500", timeoutMs: 1_000 },
    { type: "wait", tabRef: TAB, condition: "download", timeoutMs: 300 },
    { type: "open", url: `${SHOP}/#000.001.737`, disposition: "current", tabRef: TAB, profileRef: "default" },
    { type: "screenshot", tabRef: TAB, annotated: false },
    { type: "target", tabRef: TAB, nodeRef: "@e6" },
    { type: "upload", ...base, nodeRef: "@e6", files: ["/tmp/x"] },
    {
      type: "pointer",
      tabRef: TAB,
      profileRef: "default",
      origin: SHOP,
      screenshotRef: "s",
      action: "click",
      point: { x: 0.5, y: 0.5 }
    },
    {
      type: "permission",
      tabRef: TAB,
      requestRef: "permission-ab12",
      origin: SHOP,
      permissions: ["camera"],
      answer: "once"
    }
  ];

  test("only closing it goes through: every other operation, a permission answer included, is refused before anything runs", async () => {
    const asked: string[] = [];
    const tab = { id: TAB, cardShop: SHOP, ownership: "agent", guest: null };
    const host = toolHost.createBrowserToolHost({
      manager: stand({
        requireTab: (ref: string) => {
          if (ref !== TAB) throw new Error("no tab");
          return tab;
        },
        hasSessionTab: () => true,
        listTabs: () => [],
        applyScope: () => {},
        noteAgentUse: () => asked.push("noteAgentUse"),
        closeTab: () => asked.push("closeTab"),
        permissions: { answer: () => asked.push("permission") }
      }),
      adapter: stand({
        execute: async (_tab: string, command: string) => {
          asked.push(command);
          return { success: true };
        },
        release: () => asked.push("release")
      })
    });
    for (const operation of every) {
      const answer = await host.execute({ sessionId: "s1", operation }).then(
        () => "answered",
        (cause: unknown) => errorMessage(cause)
      );
      expect(answer).toContain("the tab belongs to the user now");
    }
    expect(asked).toEqual([]);
    const closed = await host.execute({ sessionId: "s1", operation: { type: "close", tabRef: TAB } });
    expect(closed.data).toEqual({ tab_ref: TAB });
    expect(asked).toEqual(["release", "closeTab"]);
  });

  test("the check is default deny: an operation added later is refused too", () => {
    const manager = stand({ requireTab: () => ({ cardShop: SHOP }) });
    expect(() => gate.refuseHandedOver(manager, stand({ type: "some_new_operation", tabRef: TAB }))).toThrow(
      "the tab belongs to the user now"
    );
    expect(() => gate.refuseHandedOver(manager, stand({ type: "close", tabRef: TAB }))).not.toThrow();
    expect(() =>
      gate.refuseHandedOver(stand({ requireTab: () => ({ cardShop: null }) }), stand({ type: "snapshot", tabRef: TAB }))
    ).not.toThrow();
  });

  test("its address and title never reach the agent: a GET form's card number and code in the address included", () => {
    const tabs = new Map<string, { cardShop: string | null }>([
      ["browser-tab-1", { cardShop: SHOP }],
      ["browser-tab-2", { cardShop: null }]
    ]);
    const listed = [
      { tab_ref: "browser-tab-1", title: "Order 7 for Alex", url: `${SHOP}/pay?cardnumber=4242424242424242&cvc=105`, favicon_url: `${SHOP}/f.png`, permission_request: { origin: SHOP } },
      { tab_ref: "browser-tab-2", title: "News", url: "https://news.example/today", favicon_url: null, permission_request: null }
    ];
    const view = gate.agentManager(
      stand({
        listTabs: () => listed,
        requireTab: (ref: string) => tabs.get(ref),
        other: () => "kept"
      })
    );
    expect(view.listTabs("s1")).toEqual([
      { tab_ref: "browser-tab-1", title: "Payment tab at booking.example", url: SHOP, favicon_url: null, permission_request: null },
      listed[1]
    ]);
    expect(stand<{ other: () => string }>(view).other()).toBe("kept");
    expect(JSON.stringify(view.listTabs("s1"))).not.toMatch(/cvc|cardnumber|Order 7|pay\?/);
  });
});
