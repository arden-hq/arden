import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DirectCdpAdapter, handOver } from "../electron/browser-cdp-adapter.ts";
import { EXTRA_CDP, inProcessRefs, type RefEntry } from "../electron/browser-cdp-dom.ts";

function createFakePage(
  onCall: (method: string, params: Record<string, unknown> | undefined) => void = () => {}
) {
  let attached = false;
  const calls: Array<{ method: string; params: Record<string, unknown> | undefined }> = [];
  const debuggerApi = Object.assign(new EventEmitter(), {
    isAttached: () => attached,
    attach: () => {
      attached = true;
    },
    detach: () => {
      attached = false;
    },
    sendCommand: async (method: string, params?: Record<string, unknown>) => {
      calls.push({ method, params });
      onCall(method, params);
      if (method === "Emulation.setFocusEmulationEnabled") return {};
      if (method === "Target.getTargetInfo") return { targetInfo: { targetId: "T-1" } };
      if (method === EXTRA_CDP.getFullAXTree) {
        return {
          nodes: [
            {
              nodeId: "1",
              ignored: false,
              role: { value: "RootWebArea" },
              name: { value: "Example" },
              childIds: ["2", "3"]
            },
            {
              nodeId: "2",
              ignored: false,
              role: { value: "button" },
              name: { value: "Sign in" },
              backendDOMNodeId: 101,
              childIds: []
            },
            {
              nodeId: "3",
              ignored: false,
              role: { value: "textbox" },
              name: { value: "Email" },
              backendDOMNodeId: 102,
              childIds: []
            }
          ]
        };
      }
      if (method === "DOM.resolveNode") {
        return { object: { objectId: `obj-${String(params?.backendNodeId)}` } };
      }
      if (method === "Runtime.callFunctionOn") {
        const fn = String(params?.functionDeclaration ?? "");
        if (fn.includes("getBoundingClientRect")) {
          return { result: { value: { x: 60, y: 184, width: 80, height: 32 } } };
        }
        return { result: { value: true } };
      }
      if (method === "Page.getLayoutMetrics") {
        return { cssVisualViewport: { clientWidth: 1000, clientHeight: 800 } };
      }
      if (method === "Page.captureScreenshot") {
        return { data: Buffer.from("fake-png").toString("base64") };
      }
      if (method === "Runtime.evaluate") {
        return { result: { value: "complete" } };
      }
      return {};
    }
  });
  return {
    calls,
    guest: {
      isDestroyed: () => false,
      getURL: () => "https://example.com/login",
      debugger: debuggerApi
    }
  };
}

describe("DirectCdpAdapter", () => {
  test("takes interactive snapshot, resolves box, clicks, fills, presses, scrolls, uploads, waits, and screenshots directly via CDP", async () => {
    const page = createFakePage();
    const pointerEvents: unknown[] = [];
    const tab = { id: "tab-1", ownership: "agent", viewScale: 2, guest: page.guest };
    const adapter = new DirectCdpAdapter({
      browserManager: {
        requireTab: () => tab,
        acquireAgentActivity: () => () => {},
        reportAgentPointer: (_tabRef, event) => pointerEvents.push(event)
      }
    });
    await adapter.initialize();

    const snap = await adapter.execute("tab-1", "snapshot", ["-i", "-c"]);
    expect(snap).toMatchObject({
      success: true,
      _boundary: { nonce: expect.stringMatching(/^untrusted-/), origin: "https://example.com" },
      data: {
        refs: {
          e1: { role: "button", name: "Sign in" },
          e2: { role: "textbox", name: "Email" }
        }
      }
    });

    const box = await adapter.box("tab-1", "@e1");
    expect(box).toEqual({ success: true, data: { x: 60, y: 184, width: 80, height: 32 } });

    const clicked = await adapter.execute("tab-1", "click", ["@e1"]);
    expect(clicked).toEqual({ success: true, data: { clicked: true } });
    expect(pointerEvents.length).toBeGreaterThan(0);
    const pressCall = page.calls.find(
      (call) =>
        call.method === "Input.dispatchMouseEvent" &&
        call.params?.type === "mousePressed"
    );
    expect(pressCall?.params?.x).toBe(200);
    expect(pressCall?.params?.y).toBe(400);

    const filled = await adapter.execute("tab-1", "fill", ["@e2", "alex@example.com"]);
    expect(filled).toEqual({ success: true, data: { filled: true } });
    expect(page.calls.some((call) => call.method === "Input.insertText")).toBe(true);

    const pressed = await adapter.execute("tab-1", "press", ["Control+a"]);
    expect(pressed).toEqual({ success: true, data: { pressed: "Control+a" } });

    const scrolled = await adapter.execute("tab-1", "scroll", ["down", "300"]);
    expect(scrolled).toEqual({ success: true, data: { scrolled: "down", amount: 300 } });

    const uploaded = await adapter.execute("tab-1", "upload", ["@e2", "/tmp/file.txt"]);
    expect(uploaded).toEqual({ success: true, data: { uploaded: 1 } });

    const waited = await adapter.execute("tab-1", "wait", ["--load", "load", "--timeout", "500"]);
    expect(waited).toEqual({ success: true, data: { load: "load" } });

    const found = await adapter.execute("tab-1", "find", [
      "role",
      "button",
      "click",
      "--name",
      "Sign in"
    ]);
    expect(found).toEqual({ success: true, data: { clicked: true } });

    const missed = await adapter.execute("tab-1", "click", ["@e99"]);
    expect(missed).toEqual({ success: false, error: "Unknown ref: @e99" });

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "arden-cdp-shot-"));
    try {
      const shotPath = path.join(dir, "shot.png");
      await adapter.execute("tab-1", "screenshot", [shotPath]);
      expect(await fs.readFile(shotPath, "utf8")).toBe("fake-png");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }

    handOver(page.guest);
    await expect(adapter.execute("tab-1", "snapshot", ["-i"])).rejects.toThrow(
      "belongs to the user"
    );
    adapter.dispose();
  });

  test("taking control stops the command before its next CDP input", async () => {
    let adapter: DirectCdpAdapter | undefined;
    const page = createFakePage((method, params) => {
      if (method === "Input.dispatchMouseEvent" && params?.type === "mouseMoved")
        adapter?.cancel("tab-1");
    });
    const tab = { id: "tab-1", ownership: "agent", viewScale: 1, guest: page.guest };
    adapter = new DirectCdpAdapter({
      browserManager: { requireTab: () => tab, acquireAgentActivity: () => () => {} }
    });
    await adapter.execute("tab-1", "snapshot", ["-i"]);
    await expect(adapter.execute("tab-1", "click", ["@e1"])).rejects.toThrow();
    const sentAfterMove = page.calls
      .slice(page.calls.findIndex((call) => call.params?.type === "mouseMoved") + 1)
      .map((call) => call.method);
    expect(sentAfterMove).toEqual([]);
    adapter.dispose();
  });

  test("taking control during an annotated screenshot still removes the badges", async () => {
    let adapter: DirectCdpAdapter | undefined;
    const page = createFakePage((method) => {
      if (method === "Page.captureScreenshot") adapter?.cancel("tab-1");
    });
    const tab = { id: "tab-1", ownership: "agent", viewScale: 1, guest: page.guest };
    adapter = new DirectCdpAdapter({
      browserManager: { requireTab: () => tab, acquireAgentActivity: () => () => {} }
    });
    await adapter.execute("tab-1", "snapshot", ["-i"]);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "arden-cdp-shot-"));
    try {
      await adapter.execute("tab-1", "screenshot", [path.join(dir, "a.png"), "--annotate"]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
    expect(
      page.calls.some((call) => String(call.params?.expression).includes("overlay\")?.remove()"))
    ).toBe(true);
    adapter.dispose();
  });

  test("a cancelled command does not finish as a partial snapshot", async () => {
    let adapter: DirectCdpAdapter | undefined;
    let described = 0;
    const page = createFakePage((method) => {
      if (method === EXTRA_CDP.describeNode && (described += 1) === 1) adapter?.cancel("tab-1");
    });
    const base = page.guest.debugger.sendCommand;
    page.guest.debugger.sendCommand = async (method: string, params?: Record<string, unknown>) =>
      method === EXTRA_CDP.getFullAXTree
        ? {
            nodes: [
              { nodeId: "1", ignored: false, role: { value: "RootWebArea" }, name: { value: "" }, childIds: ["2", "3"] },
              { nodeId: "2", ignored: false, role: { value: "Iframe" }, name: { value: "" }, backendDOMNodeId: 201, childIds: [] },
              { nodeId: "3", ignored: false, role: { value: "Iframe" }, name: { value: "" }, backendDOMNodeId: 202, childIds: [] }
            ]
          }
        : base(method, params);
    const tab = { id: "tab-1", ownership: "agent", viewScale: 1, guest: page.guest };
    adapter = new DirectCdpAdapter({
      browserManager: { requireTab: () => tab, acquireAgentActivity: () => () => {} }
    });
    await expect(adapter.execute("tab-1", "snapshot", ["-i"])).rejects.toThrow();
    adapter.dispose();
  });
});

test("refs held through a closed session keep only elements reachable without a frame session", () => {
  const entry = (ref: string, sessionId: string | undefined, ownerSession: string | undefined): [string, RefEntry] => [
    ref,
    {
      ref,
      role: "button",
      name: ref,
      backendNodeId: 1,
      sessionId,
      owners: ownerSession === undefined ? [] : [{ sessionId: ownerSession, backendNodeId: 2 }]
    }
  ];
  const kept = inProcessRefs(
    new Map([entry("@e1", undefined, undefined), entry("@e2", "frame", undefined), entry("@e3", undefined, "frame")])
  );
  expect([...kept.keys()]).toEqual(["@e1"]);
});
