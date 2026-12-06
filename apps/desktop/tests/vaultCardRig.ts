import { errorMessage } from "@arden-hq/std/errors";
import { EventEmitter } from "node:events";
import type { SecretTab } from "../electron/browser-secret-fill.cjs";
import type { CardFieldName, CardGrant } from "../electron/vault-card-pay.cjs";

export const FIRST_TAB_REF = "tab-1"
export const PAGE_LOG_ENTRY = Object.freeze({
  mouseMousePressed: `mouse ${"mousePressed"}`,
  insertText: "insertText"
})
const FRAME_COUNT_EXPRESSION = "1"
const TOP_FRAME_ID = "TOP"


export const { createVaultCards } = await import("../electron/vault-cards.cjs");
export const { createSiteSecrets } = await import("../electron/site-secrets.cjs");
export const { createVaultHost } = await import("../electron/vault-host.cjs");
export const pay = await import("../electron/vault-card-pay.cjs");
export const profile = await import("../electron/ephemeral-profile.cjs");
export const { createSiteSecretTools } = await import("../electron/browser-secret-fill.cjs");
export const gate = await import("../electron/browser-card-gate.cjs");
export const toolHost = await import("../electron/browser-tool-host.cjs");
export const bridgeModule = await import("../electron/browser-cdp-adapter.ts");
export const { executeCredentialVaultRequest, parseCredentialVaultRequest } = await import(
  "../electron/credential-vault-broker.cjs"
);

export const NUMBER = "4242424242424242";
export const CODE = "123";
export const SHOP = "https://booking.example";
export const STRIPE = "https://js.stripe.com";
export const NOW = new Date(2026, 10, 17);
export const VISA = {
  number: "4242 4242 4242 4242",
  expiry: "08/28",
  securityCode: CODE,
  nameOnCard: "Alex Morgan",
  billingContactId: ""
};

type DocumentVault = Parameters<typeof createVaultCards>[0]["vault"];

export function memoryDocuments(): DocumentVault & { documents: Map<string, unknown> } {
  const documents = new Map<string, unknown>();
  return {
    readDocument: async (target) => documents.get(target.documentKey) ?? null,
    writeDocument: async (target, value) => {
      documents.set(target.documentKey, structuredClone(value));
    },
    documents
  };
}

export const cardsOn = (vault = memoryDocuments()): ReturnType<typeof createVaultCards> => createVaultCards({ vault, now: () => NOW });

export type FakeElement = { frame: string; facts: Record<string, unknown>; node: number };

type SecretToolsOptions = Parameters<typeof createSiteSecretTools>[0];
type Guest = NonNullable<SecretTab["guest"]>;

type FakePage = {
  tab: SecretTab & { guest: Guest };
  guest: Guest;
  typed: Array<{ text: string; session: string | undefined }>;
  log: string[];
  readonly attached: number;
  adapter: SecretToolsOptions["adapter"];
  navigate: (next: string) => void;
};

export function fakeTab(options: {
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
}): FakePage {
  const typed: Array<{ text: string; session: string | undefined }> = [];
  const log: string[] = [];
  let attached = 0;
  let mark: string | undefined;
  let focused: string | undefined;
  let lastSpot: string | undefined;
  const ownerFrames = new Map<string, string>();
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
        if (expression === FRAME_COUNT_EXPRESSION) return { result: { value: 1 } };
        const inFrame = frameOfFocus();
        if (expression.includes("AUTOCOMPLETE")) {
          if (focused !== undefined && inFrame === context) return { result: { value: factsOf(focused) } };
          if (context === TOP_FRAME_ID && inFrame !== undefined)
            return { result: { value: options.top ?? { origin: SHOP, ancestors: [], field: "frame" } } };
          return { result: { value: none } };
        }
        if (focused !== undefined && inFrame === context) return { result: { objectId: `page${page}:${focused}` } };
        const ownerFrame = inFrame ?? "none";
        ownerFrames.set(`owner:${ownerFrame}`, ownerFrame);
        return { result: { objectId: `page${page}:owner:${ownerFrame}` } };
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
          if (!ownerFrames.has(ref)) lastSpot = ref;
          return { result: { value: { x: 5, y: 5, lands: !(options.covered ?? []).includes(ref) } } };
        }
        if (declaration.includes("this.dispatchEvent")) {
          const args = Array.isArray(params.arguments) ? params.arguments : [];
          const first = args[0];
          const val =
            typeof first === "object" && first !== null && "value" in first
              ? String(first.value ?? "")
              : "";
          typed.push({ text: val, session });
          return { result: { value: "ok" } };
        }
        if (declaration.includes("getComputedStyle")) return { result: { value: { x: 15, y: 15, lands: true } } };
        throw new Error(`unexpected function ${declaration.slice(0, 40)}`);
      }
      case "Runtime.releaseObject":
        return {};
      case "DOM.describeNode": {
        const ref = parse(params.objectId);
        const ownerFrame = ownerFrames.get(ref);
        if (ownerFrame !== undefined) return { node: { frameId: ownerFrame, backendNodeId: 900 } };
        return { node: { frameId: elements[ref]?.frame, backendNodeId: elements[ref]?.node } };
      }
      case "DOM.resolveNode": {
        if (params.backendNodeId === 900) {
          ownerFrames.set("owner:frame", "frame");
          return { object: { objectId: `page${page}:owner:frame` } };
        }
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
        log.push(PAGE_LOG_ENTRY.insertText);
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
    debugger: { isAttached: () => true, attach: () => {}, sendCommand },
    executeJavaScriptInIsolatedWorld: async (_world: number, [script]: Array<{ code: string }>) => {
      const code = script?.code ?? "";
      if (code.includes("=")) mark = code.slice(code.indexOf("=") + 1).trim().replace(/;$/, "").replace(/"/g, "");
      return mark;
    }
  });
  let shop: string | null = null;
  const tab: FakePage["tab"] = {
    id: FIRST_TAB_REF,
    profileId: "default",
    ownership: "agent",
    revision: 0,
    openerTabId: null,
    get cardShop() {
      return shop;
    },
    set cardShop(value: string | null) {
      shop = value;
      handedOver = true;
      log.push("handOver");
    },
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
      execute: async (_tab, command, args = []) => {
        if (handedOver) throw new Error("no connection to this tab");
        log.push(`${command} ${args[0]}`);
        focused = args[0];
        return { success: true };
      },
      endSession: async () => void log.push("endSession")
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

export type FieldFacts = Record<string, unknown>;
export const field = (origin: string, kind: string, ancestors: string[] = [SHOP], extra = {}): FieldFacts => ({
  origin,
  ancestors,
  field: "input",
  password: false,
  kind,
  placeholder: "",
  maxLength: -1,
  ...extra
});

export const PAY = { frame: "TOP", facts: { origin: SHOP, ancestors: [], field: "other" }, node: 9 };
export const onPage = (kind: string, node = 3): FakeElement => ({ frame: "TOP", facts: field(SHOP, kind, []), node });
export const inFrame = (origin: string, kind: string, node = 3, ancestors = [SHOP]): FakeElement => ({
  frame: "F1",
  facts: field(origin, kind, ancestors),
  node
});

export const grantOf = (extra: Partial<{ place: string; allowed: string[] }> = {}): CardGrant => ({
  cardId: "c".repeat(24),
  origin: SHOP,
  expiresAt: Number.POSITIVE_INFINITY,
  place: extra.place,
  allowedFrames: new Set(extra.allowed ?? []),
  title: "Visa ending 4242",
  amount: "$84.20"
});

type CheckoutField = [nodeRef: string, field: CardFieldName];
export type PayingRig = {
  tools: ReturnType<typeof createSiteSecretTools>;
  run: (fields: CheckoutField[]) => Promise<string>;
  grant: CardGrant;
};
export async function paying(
  page: ReturnType<typeof fakeTab>,
  grant = grantOf(),
  options: {
    grantFor?: () => CardGrant | undefined;
    endSession?: () => Promise<void>;
    others?: Record<string, { openerTabId: string | null; url: string; closed?: boolean }>;
  } = {}
): Promise<PayingRig> {
  const others = Object.fromEntries(
    Object.entries(options.others ?? {}).map(([ref, other]) => [
      ref,
      {
        openerTabId: other.openerTabId,
        guest: { isDestroyed: () => other.closed === true, getURL: () => other.url }
      }
    ])
  );
  const cards = cardsOn();
  await cards.add({ ...VISA, expiry: "08/40" });
  const [saved] = await cards.list();
  if (!saved) throw new Error("Payment card fixture was not saved");
  const cardId = saved.id;
  grant.cardId = cardId;
  const tools = createSiteSecretTools({
    manager: {
      listTabs: () => [FIRST_TAB_REF, ...Object.keys(others)].map((ref) => ({ tab_ref: ref })),
      requireTab: (ref: string) => (ref === FIRST_TAB_REF ? page.tab : others[ref]),
      selectTab: () => {}
    },
    adapter: { ...page.adapter, endSession: options.endSession ?? page.adapter.endSession },
    siteSecrets: () => null,
    requireTab: () => page.tab,
    tabOrigin: () => new URL(page.guest.getURL()).origin,
    onTypedSecret: () => {},
    cardPayments: () => ({
      grantFor:
        options.grantFor ??
        ((_guest: unknown, origin: string, id: string) => (origin === SHOP && id === cardId ? grant : undefined)),
      resolveCard: (id: string) => cards.resolve(id)
    })
  });
  const run = async (fields: CheckoutField[]) => {
    const output = tools.execute(
      "s1",
      {
        type: "card_checkout",
        tabRef: FIRST_TAB_REF,
        profileRef: "default",
        origin: SHOP,
        expectedRevision: page.tab.revision,
        card: cardId,
        fields: fields.map(([nodeRef, requested]) => ({ nodeRef, field: requested })),
        payRef: "@e9"
      },
      undefined
    );
    if (!output) throw new Error("Card checkout operation was not handled");
    return output.then(
      (answer) => answer.result,
      (cause: unknown) => `refused: ${errorMessage(cause)}`
    );
  };
  return { tools, run, grant };
}

export async function fillInto(page: ReturnType<typeof fakeTab>, requested: CheckoutField[1], grant = grantOf()): Promise<string> {
  const { run } = await paying(page, grant);
  return run([["@e3", requested]]);
}

export const UNTYPED =
  "refused: Arden typed nothing of the card, but the tab now belongs to the user: Arden cannot read or use it any more. Ask the user to finish the payment in that tab, or open the checkout address in a new tab and ask with vault_pay again.";
export const UNCONFIRMED =
  "refused: Arden started typing the card but could not confirm it. The tab now belongs to the user; ask them what it shows.";

export const PAID =
  "Arden typed the card and clicked Pay on booking.example. Arden cannot read or use that tab any more. The user sees it in the browser. Ask the user whether the payment went through, and what the shop says if it asks for anything more (for example a code from the bank).";
