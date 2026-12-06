import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { DirectCdpAdapter } from "../electron/browser-cdp-adapter.ts";
import { EXTRA_CDP, resolveElementBox } from "../electron/browser-cdp-dom.ts";

type Call = {
  readonly method: string;
  readonly params: Record<string, unknown> | undefined;
  readonly sessionId: string | undefined;
};

const ax = (nodes: ReadonlyArray<Record<string, unknown>>) => ({
  nodes: nodes.map((node) => ({
    ignored: false,
    childIds: [],
    ...node,
    role: { value: node.role },
    name: { value: node.name ?? "" }
  }))
});

const RECTS: Readonly<Record<string, { x: number; y: number; width: number; height: number }>> = {
  "root-200": { x: 100, y: 300, width: 400, height: 200 },
  "root-300": { x: 50, y: 600, width: 300, height: 100 },
  "root-201": { x: 10, y: 20, width: 40, height: 20 },
  "S-oop-101": { x: 5, y: 6, width: 100, height: 30 }
};

function framedPage() {
  const calls: Call[] = [];
  const live = { sessions: new Set<string>(), attached: 0 };
  const debuggerApi = Object.assign(new EventEmitter(), {
    isAttached: () => true,
    attach: () => {},
    detach: () => {},
    sendCommand: async (method: string, params?: Record<string, unknown>, sessionId?: string) => {
      calls.push({ method, params, sessionId });
      if (method === "Target.getTargetInfo") return { targetInfo: { targetId: "T-1" } };
      if (method === EXTRA_CDP.getTargets)
        return { targetInfos: [{ type: "iframe", targetId: "F-oop" }] };
      if (method === EXTRA_CDP.attachToTarget) {
        live.attached += 1;
        live.sessions.add("S-oop");
        return { sessionId: "S-oop" };
      }
      if (sessionId !== undefined && !live.sessions.has(sessionId))
        throw new Error("No session with given id");
      if (method === EXTRA_CDP.describeNode) {
        const frames: Record<number, string> = { 200: "F-same", 300: "F-oop" };
        return { node: { frameId: frames[Number(params?.backendNodeId)] } };
      }
      if (method === EXTRA_CDP.getFullAXTree) {
        if (sessionId === "S-oop")
          return ax([
            { nodeId: "o1", role: "RootWebArea", childIds: ["o2"] },
            { nodeId: "o2", role: "textbox", name: "Card number", backendDOMNodeId: 101 }
          ]);
        if (params?.frameId === "F-same")
          return ax([
            { nodeId: "s1", role: "RootWebArea", childIds: ["s2"] },
            { nodeId: "s2", role: "button", name: "Pay", backendDOMNodeId: 201 }
          ]);
        return ax([
          { nodeId: "1", role: "RootWebArea", name: "Checkout", childIds: ["2", "3", "4"] },
          { nodeId: "2", role: "button", name: "Back", backendDOMNodeId: 101 },
          { nodeId: "3", role: "Iframe", backendDOMNodeId: 200 },
          { nodeId: "4", role: "IframePresentational", backendDOMNodeId: 300 }
        ]);
      }
      if (method === "DOM.resolveNode")
        return { object: { objectId: `${sessionId ?? "root"}-${String(params?.backendNodeId)}` } };
      if (method === "Runtime.callFunctionOn") {
        const fn = String(params?.functionDeclaration ?? "");
        const rect = RECTS[String(params?.objectId)];
        if (fn.includes("activeElement")) {
          return { result: { value: { status: "focused", rect: rect ?? null } } };
        }
        return { result: { value: rect ?? true } };
      }
      return {};
    }
  });
  return {
    calls,
    live,
    guest: { isDestroyed: () => false, getURL: () => "https://shop.test/", debugger: debuggerApi }
  };
}

test("snapshots read every frame, and ref actions reach the frame the ref came from", async () => {
  const page = framedPage();
  const tab = { id: "tab-1", ownership: "agent", viewScale: 1, guest: page.guest };
  const adapter = new DirectCdpAdapter({
    browserManager: { requireTab: () => tab, acquireAgentActivity: () => () => {} }
  });
  const snap = await adapter.execute("tab-1", "snapshot", ["-i"]);
  expect(snap).toMatchObject({
    data: {
      refs: {
        e1: { role: "button", name: "Back" },
        e2: { role: "button", name: "Pay" },
        e3: { role: "textbox", name: "Card number" }
      }
    }
  });

  page.calls.length = 0;
  await adapter.execute("tab-1", "click", ["@e2"]);
  const press = page.calls.find(
    (call) => call.method === "Input.dispatchMouseEvent" && call.params?.type === "mousePressed"
  );
  expect(press).toMatchObject({ params: { x: 130, y: 330 }, sessionId: undefined });

  page.calls.length = 0;
  await adapter.execute("tab-1", "fill", ["@e3", "4242"]);
  expect(
    page.calls.find((call) => call.method === "DOM.resolveNode")?.sessionId
  ).toBe("S-oop");
  expect(page.calls.some((call) => call.method === "Input.dispatchMouseEvent")).toBe(false);
  expect(page.calls.find((call) => call.method === "Input.insertText")?.sessionId).toBe(
    undefined
  );

  const box = await adapter.box("tab-1", "@e3");
  expect(box).toEqual({ success: true, data: { x: 55, y: 606, width: 100, height: 30 } });

  page.live.sessions.clear();
  const again = await adapter.execute("tab-1", "snapshot", ["-i"]);
  expect(JSON.stringify(again)).toContain("Card number");
  expect(page.live.attached).toBe(2);
  adapter.dispose();
});

test("frame expansion stops at eight frames deep and says what it left out", async () => {
  const calls: string[] = [];
  const levels = new Map<unknown, number>();
  const debuggerApi = Object.assign(new EventEmitter(), {
    isAttached: () => true,
    attach: () => {},
    detach: () => {},
    sendCommand: async (method: string, params?: Record<string, unknown>) => {
      calls.push(method);
      if (method === "Target.getTargetInfo") return { targetInfo: { targetId: "T-1" } };
      if (method === EXTRA_CDP.describeNode) {
        const frameId = `F-${String(params?.backendNodeId)}`;
        levels.set(frameId, Number(params?.backendNodeId));
        return { node: { frameId } };
      }
      if (method === EXTRA_CDP.getFullAXTree) {
        const level = levels.get(params?.frameId) ?? 0;
        return ax([
          { nodeId: "r", role: "RootWebArea", childIds: ["f"] },
          { nodeId: "f", role: "Iframe", backendDOMNodeId: level + 1 }
        ]);
      }
      return {};
    }
  });
  const tab = {
    id: "tab-1",
    ownership: "agent",
    viewScale: 1,
    guest: { isDestroyed: () => false, getURL: () => "https://deep.test/", debugger: debuggerApi }
  };
  const adapter = new DirectCdpAdapter({
    browserManager: { requireTab: () => tab, acquireAgentActivity: () => () => {} }
  });
  const snap = await adapter.execute("tab-1", "snapshot", []);
  expect(JSON.stringify(snap)).toContain("1 beyond depth 8");
  expect(calls.filter((method) => method === EXTRA_CDP.getFullAXTree).length).toBe(9);
  adapter.dispose();
});

test("resolveElementBox avoids double-scaling nested same-process iframes and maps OOPIF quads", async () => {
  const makeDom = (
    sendCommand: (method: string, params?: Record<string, unknown>) => Promise<unknown>
  ) =>
    Object.assign(new EventEmitter(), {
      isAttached: () => true,
      attach: () => {},
      detach: () => {},
      sendCommand
    });

  const sameProcessDom = makeDom(async (method: string, params?: Record<string, unknown>) => {
    if (method === "DOM.resolveNode")
      return { object: { objectId: `sp-${String(params?.backendNodeId)}` } };
    if (method === "Runtime.callFunctionOn" && params?.objectId === "sp-202") {
      return { result: { value: { x: 40, y: 20, width: 80, height: 40 } } };
    }
    if (method === "Runtime.evaluate") {
      return { result: { value: { x: 0, y: 100 } } };
    }
    if (method === "DOM.getBoxModel" && params?.backendNodeId === 202) {
      return {
        model: {
          border: [113, 220, 193, 220, 193, 260, 113, 260]
        }
      };
    }
    throw new Error(`Unexpected CDP call ${method} ${JSON.stringify(params)}`);
  });
  const nestedSameProcess = await resolveElementBox({
    input: sameProcessDom,
    dom: sameProcessDom,
    sessionId: undefined,
    backendNodeId: 202,
    owners: [
      { dom: sameProcessDom, sessionId: undefined, backendNodeId: 200 },
      { dom: sameProcessDom, sessionId: undefined, backendNodeId: 201 }
    ]
  });
  expect(nestedSameProcess).toEqual({ x: 113, y: 120, width: 80, height: 40 });

  const oopifChildDom = makeDom(async (method: string, params?: Record<string, unknown>) => {
    if (method === "DOM.resolveNode")
      return { object: { objectId: `oop-${String(params?.backendNodeId)}` } };
    if (method === "Runtime.callFunctionOn" && params?.objectId === "oop-201") {
      return { result: { value: { x: 40, y: 20, width: 80, height: 40 } } };
    }
    if (method === "Runtime.evaluate") {
      return { result: { value: { x: 0, y: 0 } } };
    }
    if (method === "DOM.getBoxModel" && params?.backendNodeId === 201) {
      return {
        model: {
          border: [40, 20, 120, 20, 120, 60, 40, 60]
        }
      };
    }
    return {};
  });
  const oopifParentDom = makeDom(async (method: string, params?: Record<string, unknown>) => {
    if (method === "DOM.resolveNode")
      return { object: { objectId: `parent-${String(params?.backendNodeId)}` } };
    if (method === "Runtime.callFunctionOn" && params?.objectId === "parent-200") {
      return {
        result: {
          value: { x: 114, y: 214, innerWidth: 400, innerHeight: 200 }
        }
      };
    }
    if (method === "Runtime.evaluate") {
      return { result: { value: { x: 0, y: 500 } } };
    }
    if (method === "DOM.getBoxModel" && params?.backendNodeId === 200) {
      return {
        model: {
          content: [107, 707, 307, 707, 307, 807, 107, 807]
        }
      };
    }
    return {};
  });
  const scaled = await resolveElementBox({
    input: oopifParentDom,
    dom: oopifChildDom,
    sessionId: "S-oop",
    backendNodeId: 201,
    owners: [{ dom: oopifParentDom, sessionId: undefined, backendNodeId: 200 }]
  });
  expect(scaled).not.toBeNull();
  expect(scaled?.x).toBeCloseTo(127, 6);
  expect(scaled?.y).toBeCloseTo(217, 6);
  expect(scaled?.width).toBeCloseTo(40, 6);
  expect(scaled?.height).toBeCloseTo(20, 6);

  const rotatedChildDom = makeDom(async (method: string, params?: Record<string, unknown>) => {
    if (method === "DOM.resolveNode")
      return { object: { objectId: `rc-${String(params?.backendNodeId)}` } };
    if (method === "Runtime.callFunctionOn" && params?.objectId === "rc-301") {
      return { result: { value: { x: 20, y: 10, width: 40, height: 20 } } };
    }
    if (method === "Runtime.evaluate") {
      return { result: { value: { x: 0, y: 0 } } };
    }
    if (method === "DOM.getBoxModel" && params?.backendNodeId === 301) {
      return {
        model: {
          border: [20, 10, 60, 10, 60, 30, 20, 30]
        }
      };
    }
    return {};
  });
  const rotatedParentDom = makeDom(async (method: string, params?: Record<string, unknown>) => {
    if (method === "DOM.resolveNode")
      return { object: { objectId: `rp-${String(params?.backendNodeId)}` } };
    if (method === "Runtime.callFunctionOn" && params?.objectId === "rp-300") {
      return {
        result: {
          value: { x: 100, y: 200, innerWidth: 200, innerHeight: 100 }
        }
      };
    }
    if (method === "Runtime.evaluate") {
      return { result: { value: { x: 0, y: 0 } } };
    }
    if (method === "DOM.getBoxModel" && params?.backendNodeId === 300) {
      return {
        model: {
          content: [200, 200, 200, 400, 100, 400, 100, 200]
        }
      };
    }
    return {};
  });
  const rotated = await resolveElementBox({
    input: rotatedParentDom,
    dom: rotatedChildDom,
    sessionId: "S-rot",
    backendNodeId: 301,
    owners: [{ dom: rotatedParentDom, sessionId: undefined, backendNodeId: 300 }]
  });
  expect(rotated).not.toBeNull();
  expect(rotated?.x).toBeCloseTo(170, 6);
  expect(rotated?.y).toBeCloseTo(220, 6);
  expect(rotated?.width).toBeCloseTo(20, 6);
  expect(rotated?.height).toBeCloseTo(40, 6);
});

test("skips Target.getTargets without iframes, avoids OOPIF Runtime.evaluate probe, skips ignored iframes, preserves order, and emits ARIA states", async () => {
  const noIframeCalls: string[] = [];
  const plainDebugger = Object.assign(new EventEmitter(), {
    isAttached: () => true,
    attach: () => {},
    detach: () => {},
    sendCommand: async (method: string) => {
      noIframeCalls.push(method);
      if (method === "Target.getTargetInfo") return { targetInfo: { targetId: "T-plain" } };
      if (method === EXTRA_CDP.getFullAXTree) {
        return ax([
          { nodeId: "1", role: "RootWebArea", name: "Form", childIds: ["2", "3", "4", "5", "6"] },
          {
            nodeId: "2",
            role: "checkbox",
            name: "Accept",
            backendDOMNodeId: 10,
            properties: [{ name: "checked", value: { type: "tristate", value: "true" } }]
          },
          {
            nodeId: "3",
            role: "button",
            name: "Submit",
            backendDOMNodeId: 11,
            properties: [{ name: "disabled", value: { type: "boolean", value: true } }]
          },
          {
            nodeId: "4",
            role: "combobox",
            name: "Country",
            backendDOMNodeId: 12,
            properties: [{ name: "expanded", value: { type: "boolean", value: true } }]
          },
          {
            nodeId: "5",
            role: "tab",
            name: "Billing",
            backendDOMNodeId: 13,
            properties: [{ name: "selected", value: { type: "boolean", value: true } }]
          },
          {
            nodeId: "6",
            role: "Iframe",
            ignored: true,
            backendDOMNodeId: 99
          }
        ]);
      }
      return {};
    }
  });
  const plainTab = {
    id: "tab-plain",
    ownership: "agent",
    viewScale: 1,
    guest: { isDestroyed: () => false, getURL: () => "https://plain.test/", debugger: plainDebugger }
  };
  const plainAdapter = new DirectCdpAdapter({
    browserManager: { requireTab: () => plainTab, acquireAgentActivity: () => () => {} }
  });
  const snap = await plainAdapter.execute("tab-plain", "snapshot", ["-i"]);
  expect(noIframeCalls).not.toContain(EXTRA_CDP.getTargets);
  expect(noIframeCalls).not.toContain(EXTRA_CDP.describeNode);
  const text = JSON.stringify(snap);
  expect(text).toContain('checkbox \\"Accept\\" [checked] [ref=e1]');
  expect(text).toContain('button \\"Submit\\" [disabled] [ref=e2]');
  expect(text).toContain('combobox \\"Country\\" [expanded] [ref=e3]');
  expect(text).toContain('tab \\"Billing\\" [selected] [ref=e4]');
  plainAdapter.dispose();

  const page = framedPage();
  const framedTab = { id: "tab-framed", ownership: "agent", viewScale: 1, guest: page.guest };
  const framedAdapter = new DirectCdpAdapter({
    browserManager: { requireTab: () => framedTab, acquireAgentActivity: () => () => {} }
  });
  await framedAdapter.execute("tab-framed", "snapshot", ["-i"]);
  page.calls.length = 0;
  await framedAdapter.execute("tab-framed", "snapshot", ["-i"]);
  expect(
    page.calls.some(
      (call) => call.method === "Runtime.evaluate" && call.params?.expression === "1"
    )
  ).toBe(false);
  expect(page.live.attached).toBe(1);
  framedAdapter.dispose();
});
