import { EXTRA_CDP } from "../electron/browser-cdp-dom.ts";
import { errorMessage } from "@arden-hq/std/errors";
import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { TOUCH_ANSWER } from "./brokerValues";
import { FIRST_TAB_REF, PAGE_LOG_ENTRY, pay, gate, toolHost, bridgeModule, NUMBER, CODE, SHOP, STRIPE, VISA, cardsOn, fakeTab, field, PAY, onPage, inFrame, grantOf, paying, fillInto, UNTYPED, UNCONFIRMED, PAID, createSiteSecretTools, createSiteSecrets, memoryDocuments } from "./vaultCardRig";

const { newTabRecord, publicTab } = await import("../electron/browser-tab.cjs");
const { parseOperation } = await import("../electron/browser-tool-operation.cjs");

const PAYMENT_SESSION_ID = "s1";
const PAY_FRAME_ORIGIN = "https://pay.example";

function tabRecord(id: string): ReturnType<typeof newTabRecord> {
  return newTabRecord({
    id,
    profileId: "default",
    sessionId: PAYMENT_SESSION_ID,
    openerTabId: null,
    opener: undefined,
    activeScope: { kind: "home" },
    localRoot: null,
    localPdf: false
  });
}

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
    if (!card) throw new Error("Payment card fixture was not saved");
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
          if (options.answer === TOUCH_ANSWER.deny) throw new Error("cancelled");
        }
      },
      findTab: (sessionId: string, tabRef: string) =>
        sessionId === PAYMENT_SESSION_ID && tabRef === FIRST_TAB_REF
          ? {
              tab: page.tab,
              guest: page.guest,
              origin: new URL(page.guest.getURL()).origin
            }
          : undefined,
      checkFrame: async (_tab: unknown, shop: string, frame: string) =>
        options.frameThere !== false && shop === SHOP && frame === PAY_FRAME_ORIGIN,
      now: () => now
    });
    const request = {
      sessionId: "s1",
      tabRef: "tab-1",
      cardId: card.id,
      shop: SHOP,
      amount: "84.20",
      currency: "USD"
    };
    return { payments, request, prompted, page, cardId: card.id, tick: (ms: number) => (now += ms) };
  }

  test("Touch ID names the shop and the amount; the card works on that tab only after it", async () => {
    const { payments, request, prompted, page, cardId } = await paymentsWith();
    expect(payments.grantFor(page.guest, SHOP, cardId)).toBeUndefined();
    expect(await payments.approve(request)).toBe("approved");
    expect(prompted).toEqual(["pay $84.20 at booking.example, the amount Arden read on the page"]);
    expect(payments.grantFor(page.guest, SHOP, cardId)).toMatchObject({ origin: SHOP });
    expect(payments.grantFor(page.guest, SHOP, "d".repeat(24))).toBeUndefined();
  });

  test("no Touch ID on this Mac, a cancelled prompt, another shop or a gone tab open nothing", async () => {
    const none = await paymentsWith({ canPrompt: false });
    await expect(none.payments.approve(none.request)).rejects.toThrow("cannot ask for Touch ID");
    expect(none.prompted).toEqual([]);
    const denied = await paymentsWith({ answer: "deny" });
    await expect(denied.payments.approve(denied.request)).rejects.toThrow("Touch ID did not confirm");
    expect(denied.payments.grantFor(denied.page.guest, SHOP, denied.cardId)).toBeUndefined();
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
    expect(payments.grantFor(page.guest, SHOP, cardId)).toBeUndefined();
  });

  test("the window ends when the tab leaves the shop, and does not come back", async () => {
    const { payments, request, page, cardId } = await paymentsWith();
    await payments.approve(request);
    page.navigate(`${SHOP}/confirm`);
    expect(payments.grantFor(page.guest, SHOP, cardId)).toBeDefined();
    page.navigate("https://other.example/");
    page.navigate(`${SHOP}/checkout`);
    expect(payments.grantFor(page.guest, SHOP, cardId)).toBeUndefined();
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
    expect(page.log.filter((entry) => entry === PAGE_LOG_ENTRY.mouseMousePressed)).toHaveLength(3);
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
    expect(page.log.slice(page.log.indexOf("insertText") + 1).filter((entry) => entry === PAGE_LOG_ENTRY.insertText || entry === PAGE_LOG_ENTRY.mouseMousePressed)).toEqual([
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
    expect(covered.log.filter((entry) => entry === PAGE_LOG_ENTRY.mouseMousePressed)).toHaveLength(1);
  });

});

describe("no connection to a handed-over tab", () => {
  const contents = (target: unknown = { targetInfo: { targetId: "T1", type: "page" } }) => {
    let attached = false;
    const debuggerApi = Object.assign(new EventEmitter(), {
      isAttached: () => attached,
      attach: () => void (attached = true),
      detach: () => void (attached = false),
      sendCommand: async (method: string) => {
        if (method === "Target.getTargetInfo") return target;
        if (method === "Emulation.setFocusEmulationEnabled") return {};
        if (method === EXTRA_CDP.getFullAXTree) return { nodes: [] };
        throw new Error(`Unexpected debugger command: ${method}`);
      }
    });
    return { isDestroyed: () => false, getURL: () => SHOP, debugger: debuggerApi };
  };

  const adapterFor = (pages: Record<string, ReturnType<typeof contents>>) =>
    new bridgeModule.DirectCdpAdapter({
      browserManager: {
        requireTab: (tabRef: string) => {
          const guest = pages[tabRef];
          if (!guest) throw new Error(`Unknown tab ${tabRef}`);
          return { id: tabRef, ownership: "agent", viewScale: 1, guest };
        },
        acquireAgentActivity: () => () => {}
      }
    });

  test("a failed target lookup leaves the debugger available", async () => {
    const page = contents({ targetInfo: {} });
    const adapter = adapterFor({ "tab-1": page });
    await expect(adapter.execute("tab-1", "read", [])).rejects.toThrow("browser tab target is unavailable");
    expect(page.debugger.isAttached()).toBe(false);
  });

  test("handing over closes the live session, and none is opened again", async () => {
    const page = contents();
    const other = contents();
    const adapter = adapterFor({ "tab-1": page, "tab-2": other });
    const first = await adapter.execute("tab-1", "read", []);
    expect(first).toMatchObject({ success: true });
    expect(page.debugger.isAttached()).toBe(true);
    bridgeModule.handOver(page);
    expect(page.debugger.isAttached()).toBe(false);
    await expect(adapter.execute("tab-1", "read", [])).rejects.toThrow("belongs to the user");
    const second = await adapter.execute("tab-2", "read", []);
    expect(second).toMatchObject({ success: true });
    adapter.release("tab-2");
    expect(other.debugger.isAttached()).toBe(false);
  });

});

describe("the password fill", () => {
  async function passwordTools(top: Record<string, unknown>, movesOn = false) {
    const page = fakeTab({ elements: { "@e2": { frame: "TOP", facts: top, node: 2 } }, movesOn });
    const siteSecrets = createSiteSecrets({ vault: memoryDocuments() });
    await siteSecrets.save({ origin: SHOP, name: "password", value: "correct-horse-battery" });
    const tools = createSiteSecretTools({
      manager: {
        listTabs: () => [],
        requireTab: () => page.tab,
        selectTab: () => {
          throw new Error("Password fill unexpectedly selected a tab");
        }
      },
      adapter: page.adapter,
      siteSecrets: () => siteSecrets,
      requireTab: () => page.tab,
      tabOrigin: () => SHOP,
      onTypedSecret: () => {}
    });
    const fill = () => {
      const output = tools.execute(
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
      if (!output) throw new Error("Password fill operation was not handled");
      return output;
    };
    return { page, tools, fill };
  }

  test("a typed password is scrubbed from a page read before it is cut to size", async () => {
    const { page, tools, fill } = await passwordTools({ origin: SHOP, ancestors: [], field: "input", password: true });
    await fill();
    expect(tools.scrubPage(page.tab, { snapshot: `${"x".repeat(990)}correct-horse-battery` })).toEqual({
      snapshot: `${"x".repeat(990)}[saved secret]`
    });
  });

  test("refuses typing more text after a saved password with an actionable lock message while allowing press", async () => {
    const { page, tools, fill } = await passwordTools({ origin: SHOP, ancestors: [], field: "input", password: true });
    await fill();
    await expect(
      tools.refuseTypedSecret("s1", page.tab, { action: "fill", value: "user@example.com" })
    ).rejects.toThrow("Taking a fresh snapshot will not clear this lock");
    await expect(
      tools.refuseTypedSecret("s1", page.tab, { action: "press", value: "Enter" })
    ).resolves.toBeUndefined();
  });

  test("atomic usernameTarget + secret fills username then password and enforces parse and field guards", async () => {
    const parsed = parseOperation({
      type: "act",
      tabRef: "tab-1",
      profileRef: "default",
      origin: SHOP,
      expectedRevision: 0,
      action: "fill",
      target: { nodeRef: "@e2", exact: true },
      secret: "password",
      usernameTarget: { nodeRef: "@e1" }
    });
    expect(parsed).toMatchObject({
      type: "act",
      secret: "password",
      usernameTarget: { nodeRef: "@e1", exact: true }
    });

    expect(() =>
      parseOperation({
        type: "act",
        tabRef: "tab-1",
        profileRef: "default",
        origin: SHOP,
        expectedRevision: 0,
        action: "fill",
        target: { nodeRef: "@e2", exact: true },
        value: "plain",
        usernameTarget: { nodeRef: "@e1" }
      })
    ).toThrow("Username target requires a site secret fill action");

    expect(() =>
      parseOperation({
        type: "act",
        tabRef: "tab-1",
        profileRef: "default",
        origin: SHOP,
        expectedRevision: 0,
        action: "click",
        target: { nodeRef: "@e2", exact: true },
        usernameTarget: { nodeRef: "@e1" }
      })
    ).toThrow("Username target requires a site secret fill action");

    const page = fakeTab({
      elements: {
        "@e1": { frame: "TOP", facts: { origin: SHOP, ancestors: [], field: "input", password: false }, node: 1 },
        "@e2": { frame: "TOP", facts: { origin: SHOP, ancestors: [], field: "input", password: true }, node: 2 }
      }
    });
    const siteSecrets = createSiteSecrets({ vault: memoryDocuments() });
    await siteSecrets.save({
      origin: SHOP,
      name: "password",
      value: "correct-horse-battery",
      userName: "alex@booking.example"
    });
    await siteSecrets.save({
      origin: SHOP,
      name: "noprefix",
      value: "only-pass"
    });
    const tools = createSiteSecretTools({
      manager: {
        listTabs: () => [],
        requireTab: () => page.tab,
        selectTab: () => {
          throw new Error("Unexpected selectTab");
        }
      },
      adapter: page.adapter,
      siteSecrets: () => siteSecrets,
      requireTab: () => page.tab,
      tabOrigin: () => SHOP,
      onTypedSecret: () => {}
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
          target: { nodeRef: "@e2", exact: false },
          usernameTarget: { nodeRef: "@e1", exact: true },
          secret: "noprefix"
        },
        undefined
      )
    ).rejects.toThrow("No username is saved for secret noprefix");
    expect(page.typed).toEqual([]);
    expect(page.tab.revision).toBe(0);

    const out = await tools.execute(
      "s1",
      {
        type: "act",
        tabRef: "tab-1",
        profileRef: "default",
        origin: SHOP,
        expectedRevision: 0,
        action: "fill",
        target: { nodeRef: "@e2", exact: false },
        usernameTarget: { nodeRef: "@e1", exact: true },
        secret: "password"
      },
      undefined
    );
    expect(page.typed.map((entry) => entry.text)).toEqual([
      "alex@booking.example",
      "correct-horse-battery"
    ]);
    expect(out?.data).toMatchObject({ secret: "password", filled_username: true });
    expect(tools.scrubPage(page.tab, "pw=correct-horse-battery")).toBe("pw=[saved secret]");

    const badUserPage = fakeTab({
      elements: {
        "@e1": { frame: "TOP", facts: { origin: SHOP, ancestors: [], field: "input", password: true }, node: 1 },
        "@e2": { frame: "TOP", facts: { origin: SHOP, ancestors: [], field: "input", password: true }, node: 2 }
      }
    });
    const badTools = createSiteSecretTools({
      manager: {
        listTabs: () => [],
        requireTab: () => badUserPage.tab,
        selectTab: () => {}
      },
      adapter: badUserPage.adapter,
      siteSecrets: () => siteSecrets,
      requireTab: () => badUserPage.tab,
      tabOrigin: () => SHOP,
      onTypedSecret: () => {}
    });
    await expect(
      badTools.execute(
        "s1",
        {
          type: "act",
          tabRef: "tab-1",
          profileRef: "default",
          origin: SHOP,
          expectedRevision: 0,
          action: "fill",
          target: { nodeRef: "@e2", exact: false },
          usernameTarget: { nodeRef: "@e1", exact: true },
          secret: "password"
        },
        undefined
      )
    ).rejects.toThrow("non-password input field");
    expect(badUserPage.typed).toEqual([]);
  });

  test("atomic usernameTarget preflights attachment and abort, binds exact focus node, and reports outcome_unknown after username write", async () => {
    const siteSecrets = createSiteSecrets({ vault: memoryDocuments() });
    await siteSecrets.save({
      origin: SHOP,
      name: "password",
      value: "correct-horse-battery",
      userName: "alex@booking.example"
    });
    const atomicOp = {
      type: "act" as const,
      tabRef: "tab-1",
      profileRef: "default",
      origin: SHOP,
      expectedRevision: 0,
      action: "fill" as const,
      target: { nodeRef: "@e2", exact: false },
      usernameTarget: { nodeRef: "@e1", exact: true },
      secret: "password"
    };
    const makeTools = (
      page: ReturnType<typeof fakeTab>,
      adapterOverride: Partial<Parameters<typeof createSiteSecretTools>[0]["adapter"]> = {}
    ) =>
      createSiteSecretTools({
        manager: { listTabs: () => [], requireTab: () => page.tab, selectTab: () => {} },
        adapter: { ...page.adapter, ...adapterOverride },
        siteSecrets: () => siteSecrets,
        requireTab: () => page.tab,
        tabOrigin: () => SHOP,
        onTypedSecret: () => {}
      });

    const detachedPwPage = fakeTab({
      elements: {
        "@e1": { frame: "TOP", facts: { origin: SHOP, ancestors: [], field: "input", password: false }, node: 1 },
        "@e2": { frame: "TOP", facts: { origin: SHOP, ancestors: [], field: "input", password: true }, node: 2 }
      }
    });
    const detachedTools = makeTools(detachedPwPage, {
      isAttached: async (_tabRef, nodeRef) => nodeRef === "@e1"
    });
    await expect(detachedTools.execute("s1", atomicOp, undefined)).rejects.toThrow(
      "password field is no longer attached"
    );
    expect(detachedPwPage.typed).toEqual([]);
    expect(detachedPwPage.tab.revision).toBe(0);

    const abortedController = new AbortController();
    abortedController.abort();
    let abortCaught: unknown;
    try {
      await detachedTools.execute("s1", atomicOp, abortedController.signal);
    } catch (error) {
      abortCaught = error;
    }
    expect(abortCaught).toMatchObject({ code: "browser_cancelled" });
    expect(detachedPwPage.tab.revision).toBe(0);

    const stolenFocusPage = fakeTab({
      elements: {
        "@e1": { frame: "TOP", facts: { origin: SHOP, ancestors: [], field: "input", password: false }, node: 1 },
        "@e2": { frame: "TOP", facts: { origin: SHOP, ancestors: [], field: "input", password: true }, node: 2 },
        "@e3": { frame: "TOP", facts: { origin: SHOP, ancestors: [], field: "input", password: false }, node: 3 }
      }
    });
    const stolenFocusTools = makeTools(stolenFocusPage, {
      execute: async (tabRef, command, args = [], opts) => {
        if (command === "focus" && args[0] === "@e1") {
          await stolenFocusPage.adapter.execute(tabRef, command, ["@e3"], opts);
          return { success: true, data: { focused: true, backendNodeId: 1, topFrame: true } };
        }
        return stolenFocusPage.adapter.execute(tabRef, command, args, opts);
      }
    });
    await expect(stolenFocusTools.execute("s1", atomicOp, undefined)).rejects.toThrow(
      "Focus did not stay on the approved username field"
    );
    expect(stolenFocusPage.typed).toEqual([]);

    const lostAfterTypePage = fakeTab({
      steal: true,
      elements: {
        "@e1": { frame: "TOP", facts: { origin: SHOP, ancestors: [], field: "input", password: false }, node: 1 },
        "@e2": { frame: "TOP", facts: { origin: SHOP, ancestors: [], field: "input", password: true }, node: 2 }
      }
    });
    let lostAfterTypeCaught: unknown;
    try {
      await makeTools(lostAfterTypePage).execute("s1", atomicOp, undefined);
    } catch (error) {
      lostAfterTypeCaught = error;
    }
    expect(lostAfterTypeCaught).toMatchObject({
      code: "browser_action_outcome_unknown",
      outcomeUnknown: true
    });
    expect(errorMessage(lostAfterTypeCaught).toLowerCase()).not.toContain("nothing was typed");

    const nonPwTargetPage = fakeTab({
      elements: {
        "@e1": { frame: "TOP", facts: { origin: SHOP, ancestors: [], field: "input", password: false }, node: 1 },
        "@e2": { frame: "TOP", facts: { origin: SHOP, ancestors: [], field: "input", password: false }, node: 2 }
      }
    });
    await expect(makeTools(nonPwTargetPage).execute("s1", atomicOp, undefined)).rejects.toThrow(
      "only into a password field"
    );
    expect(nonPwTargetPage.typed).toEqual([]);
    expect(nonPwTargetPage.tab.revision).toBe(0);

    for (const mode of ["redirected", "failed"] as const) {
      const pwCheckPage = fakeTab({
        elements: {
          "@e1": { frame: "TOP", facts: { origin: SHOP, ancestors: [], field: "input", password: false }, node: 1 },
          "@e2": { frame: "TOP", facts: { origin: SHOP, ancestors: [], field: "input", password: false }, node: 2 },
          "@e3": { frame: "TOP", facts: { origin: SHOP, ancestors: [], field: "input", password: true }, node: 3 }
        }
      });
      await pwCheckPage.adapter.execute("tab-1", "focus", ["@e3"]);
      const pwTools = makeTools(pwCheckPage, {
        execute: async (tabRef, command, args = [], opts) => {
          if (command === "focus" && args[0] === "@e2") {
            if (mode === "failed") throw new Error("Element is not focusable");
            await pwCheckPage.adapter.execute(tabRef, command, ["@e3"], opts);
            return { success: true, data: { focused: true, backendNodeId: 2, topFrame: true } };
          }
          return pwCheckPage.adapter.execute(tabRef, command, args, opts);
        }
      });
      await expect(pwTools.execute("s1", atomicOp, undefined)).rejects.toThrow(
        mode === "failed" ? "could not be focused" : "approved password field"
      );
      expect(pwCheckPage.typed).toEqual([]);
      expect(pwCheckPage.tab.revision).toBe(0);
    }

    const pwFailsAfterUserPage = fakeTab({
      elements: {
        "@e1": { frame: "TOP", facts: { origin: SHOP, ancestors: [], field: "input", password: false }, node: 1 },
        "@e2": { frame: "TOP", facts: { origin: SHOP, ancestors: [], field: "input", password: true }, node: 2 }
      }
    });
    let partialCaught: unknown;
    try {
      await makeTools(pwFailsAfterUserPage, {
        execute: async (tabRef, command, args = [], opts) => {
          if (command === "click" && args[0] === "@e2") {
            return { success: false, error: "Element vanished" };
          }
          return pwFailsAfterUserPage.adapter.execute(tabRef, command, args, opts);
        }
      }).execute("s1", atomicOp, undefined);
    } catch (error) {
      partialCaught = error;
    }
    expect(pwFailsAfterUserPage.typed.map((entry) => entry.text)).toEqual(["alex@booking.example"]);
    expect(partialCaught).toMatchObject({
      code: "browser_action_outcome_unknown",
      outcomeUnknown: true
    });
    expect(errorMessage(partialCaught)).toContain("already typed the saved username");
    expect(errorMessage(partialCaught).toLowerCase()).not.toContain("nothing was typed");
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
    const tab = tabRecord(TAB);
    tab.cardShop = SHOP;
    const unexpected = (method: string): never => {
      asked.push(method);
      throw new Error(`Unexpected browser call: ${method}`);
    };
    const host = toolHost.createBrowserToolHost({
      manager: {
        requireTab: (ref: string) => {
          if (ref !== TAB) throw new Error("no tab");
          return tab;
        },
        hasSessionTab: () => true,
        listTabs: () => [],
        applyScope: () => {},
        noteAgentUse: () => asked.push("noteAgentUse"),
        closeTab: () => asked.push("closeTab"),
        navigate: () => unexpected("navigate"),
        selectTab: () => unexpected("selectTab"),
        createTab: () => unexpected("createTab"),
        openLocalPage: () => unexpected("openLocalPage"),
        acquireAgentActivity: () => unexpected("acquireAgentActivity"),
        reportAgentPointer: () => unexpected("reportAgentPointer"),
        downloads: null,
        wake: () => unexpected("wake"),
        permissions: {
          answer: () => unexpected("permission"),
          check: () => unexpected("permission check"),
          request: () => unexpected("permission request"),
          pageChanged: () => unexpected("permission page change"),
          end: () => unexpected("permission end"),
          forget: () => unexpected("forget permission")
        }
      },
      adapter: {
        execute: async (_tab: string, command: string) => {
          asked.push(command);
          return { success: true };
        },
        release: () => asked.push("release"),
        endSession: () => unexpected("endSession")
      }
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
    const payTab = tabRecord("browser-tab-1");
    payTab.cardShop = SHOP;
    const newsTab = tabRecord("browser-tab-2");
    const tabs = new Map([payTab, newsTab].map((tab) => [tab.id, tab]));
    const payment = {
      ...publicTab(payTab),
      title: "Order 7 for Alex",
      url: `${SHOP}/pay?cardnumber=4242424242424242&cvc=105`,
      favicon_url: `${SHOP}/f.png`,
      permission_request: {
        origin: SHOP,
        request_ref: "permission-ab12",
        permissions: ["camera"],
        waiting: true
      } satisfies NonNullable<ReturnType<typeof publicTab>["permission_request"]>
    };
    const news = { ...publicTab(newsTab), title: "News", url: "https://news.example/today" };
    const view = gate.agentManager({
      listTabs: (_sessionId?: string) => [payment, news],
      requireTab: (ref: string) => tabs.get(ref),
      other: () => "kept"
    });
    expect(view.listTabs("s1")).toEqual([
      { ...payment, title: "Payment tab at booking.example", url: SHOP, favicon_url: null, permission_request: null },
      news
    ]);
    expect(view.other()).toBe("kept");
    expect(JSON.stringify(view.listTabs("s1"))).not.toMatch(/cvc|cardnumber|Order 7|pay\?/);
  });
});
