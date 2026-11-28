import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { DirectCdpAdapter } from "../electron/browser-cdp-adapter.ts";
import { EXTRA_CDP } from "../electron/browser-cdp-dom.ts";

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
      if (method === "Runtime.callFunctionOn")
        return { result: { value: RECTS[String(params?.objectId)] ?? true } };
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
