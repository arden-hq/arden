import { CDP_METHOD, CDP_MOUSE_EVENT } from "../../../tooling/cdp-values.mjs";
import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DirectCdpAdapter, handOver } from "../electron/browser-cdp-adapter.ts";
import { EXTRA_CDP } from "../electron/browser-cdp-dom.ts";

function createFakePage() {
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
      if (method === CDP_METHOD.setFocusEmulationEnabled) return {};
      if (method === CDP_METHOD.getTargetInfo) return { targetInfo: { targetId: "T-1" } };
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
      if (method === CDP_METHOD.resolveNode) {
        return { object: { objectId: `obj-${String(params?.backendNodeId)}` } };
      }
      if (method === CDP_METHOD.callFunctionOn) {
        const fn = String(params?.functionDeclaration ?? "");
        if (fn.includes("scrollIntoView")) {
          return { result: { value: { x: 100, y: 200, width: 80, height: 32 } } };
        }
        if (fn.includes("getBoundingClientRect")) {
          return { result: { value: { x: 60, y: 184, width: 80, height: 32 } } };
        }
        return { result: { value: true } };
      }
      if (method === CDP_METHOD.getLayoutMetrics) {
        return { cssVisualViewport: { clientWidth: 1000, clientHeight: 800 } };
      }
      if (method === CDP_METHOD.captureScreenshot) {
        return { data: Buffer.from("fake-png").toString("base64") };
      }
      if (method === CDP_METHOD.evaluate) {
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
        call.method === CDP_METHOD.dispatchMouseEvent &&
        call.params?.type === CDP_MOUSE_EVENT.mousePressed
    );
    expect(pressCall?.params?.x).toBe(200);
    expect(pressCall?.params?.y).toBe(400);

    const filled = await adapter.execute("tab-1", "fill", ["@e2", "alex@example.com"]);
    expect(filled).toEqual({ success: true, data: { filled: true } });
    expect(page.calls.some((call) => call.method === CDP_METHOD.insertText)).toBe(true);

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
});
