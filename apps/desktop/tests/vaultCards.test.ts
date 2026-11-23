import { errorMessage } from "@arden-hq/std/errors";
import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync } from "node:fs";
import net from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

const { createVaultCards } = await import("../electron/vault-cards.cjs");
const { createSiteSecrets } = await import("../electron/site-secrets.cjs");
const { createVaultHost } = await import("../electron/vault-host.cjs");
const pay = await import("../electron/vault-card-pay.cjs");
const profile = await import("../electron/ephemeral-profile.cjs");
const { createSiteSecretTools } = await import("../electron/browser-secret-fill.cjs");
const gate = await import("../electron/browser-card-gate.cjs");
const toolHost = await import("../electron/browser-tool-host.cjs");
const bridgeModule = await import("../electron/browser-cdp-bridge.cjs");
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
      [false, { ARDEN_EPHEMERAL: "1", ARDEN_TOUCH_ID_STANDIN: "approve" }],
      [true, { ARDEN_EPHEMERAL: "1", ARDEN_DESKTOP_USER_DATA: throwawayFolder(), ARDEN_TOUCH_ID_STANDIN: "approve" }],
      [false, { ARDEN_EPHEMERAL: "1", ARDEN_DESKTOP_USER_DATA: path.join(elsewhere, "electron"), ARDEN_TOUCH_ID_STANDIN: "approve" }],
      [false, { ARDEN_EPHEMERAL: "1", ARDEN_DESKTOP_USER_DATA: homedir(), ARDEN_TOUCH_ID_STANDIN: "approve" }],
      [false, { ARDEN_EPHEMERAL: "1", ARDEN_DESKTOP_USER_DATA: throwawayFolder(), ARDEN_TOUCH_ID_STANDIN: "yes" }]
    ] as const) {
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

type FakeElement = { frame: string; facts: Record<string, unknown>; node: number };

function fakeTab(options: {
  elements: Record<string, FakeElement>;
  url?: string;
  top?: Record<string, unknown>;
  later?: Record<string, Record<string, unknown>>;
  stolenBy?: string;
  steal?: boolean;
  covered?: string[];
  gone?: string[];
  movesOn?: boolean;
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
const onPage = (kind: string, node = 3): FakeElement => ({ frame: "TOP", facts: field(SHOP, kind, []), node });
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

async function paying(
  page: ReturnType<typeof fakeTab>,
  grant = grantOf(),
  options: {
    grantFor?: () => ReturnType<typeof grantOf> | undefined;
    endSession?: () => Promise<void>;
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

async function fillInto(page: ReturnType<typeof fakeTab>, requested: "number" | "security_code" | "name", grant = grantOf()) {
  const { run } = await paying(page, grant);
  return run([["@e3", requested]]);
}

const UNTYPED =
  "refused: Arden typed nothing of the card, but the tab now belongs to the user: Arden cannot read or use it any more. Ask the user to finish the payment in that tab, or open the checkout address in a new tab and ask with vault_pay again.";
const UNCONFIRMED =
  "refused: Arden started typing the card but could not confirm it. The tab now belongs to the user; ask them what it shows.";

const PAID =
  "Arden typed the card and clicked Pay on booking.example. Arden cannot read or use that tab any more. The user sees it in the browser. Ask the user whether the payment went through, and what the shop says if it asks for anything more (for example a code from the bank).";

describe("payment frames: the 6a rule, case by case", () => {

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

  test("2b. the frame must sit directly in the shop's page", async () => {
    const page = fakeTab({ oopif: true, elements: { "@e3": inFrame(STRIPE, "number", 3, [STRIPE, SHOP]), "@e9": PAY } });
    expect(await fillInto(page, "number")).toContain("directly");
    const other = fakeTab({ oopif: true, elements: { "@e3": inFrame(STRIPE, "number", 3, ["https://ads.example"]), "@e9": PAY } });
    expect(await fillInto(other, "number")).toContain("directly");
    refusedBefore(page);
    refusedBefore(other);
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
    const split = fakeTab({
      oopif: true,
      elements: { "@e3": inFrame(STRIPE, "number"), "@e4": onPage("csc", 4), "@e9": PAY }
    });
    const { run } = await paying(split);
    expect(await run([["@e3", "number"], ["@e4", "security_code"]])).toContain("same place");
    refusedBefore(split);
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
    const named = fakeTab({
      oopif: true,
      elements: { "@e3": inFrame(STRIPE, "number"), "@e4": onPage("name", 4), "@e9": PAY }
    });
    const namedRun = await paying(named);
    expect(await namedRun.run([["@e3", "number"], ["@e4", "name"]])).toBe(PAID);
    expect(named.typed.map((typed) => typed.text)).toEqual([NUMBER, "Alex Morgan"]);
  });

});

describe("the approval with Touch ID", () => {
  async function paymentsWith(
    options: {
      canPrompt?: boolean;
      answer?: "approve" | "deny";
      frameThere?: boolean;
      whilePrompting?: (page: ReturnType<typeof fakeTab>) => void;
    } = {}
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
          options.whilePrompting?.(page);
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

  test("a tab that leaves the shop while Touch ID is open gets no approval", async () => {
    const { payments, request, page, cardId } = await paymentsWith({
      whilePrompting: (tab) => tab.navigate("https://other.example/")
    });
    await expect(payments.approve(request)).rejects.toThrow();
    page.navigate(`${SHOP}/checkout`);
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
    expect(page.log.slice(at("handOver") + 1).filter((entry) => !/^(endSession|insertText|mouse )/.test(entry))).toEqual([]);
    expect(page.log.filter((entry) => entry === "mouse mousePressed")).toHaveLength(3);
    expect(page.typed.map((typed) => typed.text)).toEqual([NUMBER, CODE]);
    expect(page.tab.cardShop).toBe(SHOP);
  });

  test("each way a checkout ends says what is true: before the handover the tab is still the agent's; after it, typed or not", async () => {
    const before = fakeTab({ elements: { "@e3": onPage("csc"), "@e9": PAY } });
    const refused = await fillInto(before, "number");
    expect(refused).toContain("nothing was typed");
    expect(before.tab.cardShop).toBeNull();
    const untyped = fakeTab({ elements: { "@e3": onPage("number"), "@e9": PAY }, gone: ["@e3"] });
    expect(await fillInto(untyped, "number")).toBe(UNTYPED);
    expect(untyped.typed).toEqual([]);
    const half = fakeTab({ elements: { "@e3": onPage("number"), "@e4": onPage("csc", 4), "@e9": PAY }, gone: ["@e4"] });
    const { run } = await paying(half);
    expect(await run([["@e3", "number"], ["@e4", "security_code"]])).toBe(UNCONFIRMED);
    expect(half.typed.map((typed) => typed.text)).toEqual([NUMBER]);
    const unpaid = fakeTab({ elements: { "@e3": onPage("number"), "@e9": PAY }, gone: ["@e9"] });
    expect(await fillInto(unpaid, "number")).toBe(UNCONFIRMED);
  });

  test("a navigation of the tab between two fields stops the typing before the next keystroke", async () => {
    const page = fakeTab({
      elements: { "@e3": onPage("number"), "@e4": onPage("csc", 4), "@e9": PAY },
      leavesAfter: 1
    });
    const { run } = await paying(page);
    expect(await run([["@e3", "number"], ["@e4", "security_code"]])).toContain("could not confirm");
    expect(page.typed.map((typed) => typed.text)).toEqual([NUMBER]);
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

});

describe("no connection to a handed-over tab", () => {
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
    const other = await bridgeModule.createCdpBridge().issue(stand(contents()));
    expect(other.url).toContain("/cdp/");
    other.close();
  });

});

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
