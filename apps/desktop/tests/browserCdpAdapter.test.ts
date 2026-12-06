import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DirectCdpAdapter, handOver } from "../electron/browser-cdp-adapter.ts";
import { EXTRA_CDP, inProcessRefs, type RefEntry } from "../electron/browser-cdp-dom.ts";
import { newTabRecord } from "../electron/browser-tab.cjs";
import { BrowserToolHostError } from "../electron/browser-tool-errors.cjs";
import { createBrowserToolHost } from "../electron/browser-tool-host.cjs";
import { fieldOf } from "../electron/unknown.cjs";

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
    sendCommand: async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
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
        if (fn.includes("activeElement")) {
          return {
            result: {
              value: { status: "focused", rect: { x: 60, y: 184, width: 80, height: 32 } }
            }
          };
        }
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

  test("uploading to a non-file-input element returns a clear target miss without closing the CDP session", async () => {
    const page = createFakePage();
    const base = page.guest.debugger.sendCommand;
    page.guest.debugger.sendCommand = async (method: string, params?: Record<string, unknown>) => {
      if (method === EXTRA_CDP.setFileInputFiles) {
        throw new Error("Node is not a file input element");
      }
      return base(method, params);
    };
    const tab = { id: "tab-1", ownership: "agent", viewScale: 1, guest: page.guest };
    const adapter = new DirectCdpAdapter({
      browserManager: { requireTab: () => tab, acquireAgentActivity: () => () => {} }
    });
    await adapter.execute("tab-1", "snapshot", ["-i", "-c"]);

    const rejected = await adapter.execute("tab-1", "upload", ["@e1", "/tmp/cv.pdf"]);
    expect(rejected).toEqual({
      success: false,
      error:
        'Target @e1 is not a file input element. Pick the file input ref (usually shown with value="No file chosen" or a filename) instead of its companion button.'
    });
    expect(page.guest.debugger.isAttached()).toBe(true);
    adapter.dispose();
  });

  test("fill focuses directly without raw mouse clicks, runs in one DOM.resolveNode, and rejects unfocused or detached fields", async () => {
    const page = createFakePage();
    const pointerEvents: unknown[] = [];
    const tab = { id: "tab-1", ownership: "agent", viewScale: 1, guest: page.guest };
    const adapter = new DirectCdpAdapter({
      browserManager: {
        requireTab: () => tab,
        acquireAgentActivity: () => () => {},
        reportAgentPointer: (_tabRef, event) => pointerEvents.push(event)
      }
    });
    await adapter.execute("tab-1", "snapshot", ["-i", "-c"]);
    page.calls.length = 0;
    await adapter.execute("tab-1", "fill", ["@e2", "hello"]);
    expect(page.calls.filter((call) => call.method === "DOM.resolveNode")).toHaveLength(1);
    expect(page.calls.some((call) => call.method === "Input.dispatchMouseEvent")).toBe(false);
    expect(pointerEvents.length).toBeGreaterThan(0);
    expect(page.calls.some((call) => call.method === "Input.insertText")).toBe(true);

    const base = page.guest.debugger.sendCommand;
    let focusStatus: "unfocused" | "detached" = "unfocused";
    page.guest.debugger.sendCommand = async (method: string, params?: Record<string, unknown>) => {
      if (
        method === "Runtime.callFunctionOn" &&
        String(params?.functionDeclaration ?? "").includes("activeElement")
      ) {
        return { result: { value: focusStatus } };
      }
      return base(method, params);
    };
    page.calls.length = 0;
    await expect(adapter.execute("tab-1", "fill", ["@e2", "secret"])).rejects.toThrow(
      "could not be focused"
    );
    expect(page.calls.some((call) => call.method === "Input.insertText")).toBe(false);
    expect(page.guest.debugger.isAttached()).toBe(true);

    focusStatus = "detached";
    await expect(adapter.execute("tab-1", "fill", ["@e2", "secret"])).rejects.toThrow(
      "no longer attached"
    );
    expect(page.calls.some((call) => call.method === "Input.insertText")).toBe(false);
    expect(page.guest.debugger.isAttached()).toBe(true);

    let postClearStatus: "unfocused_after_clear" | "detached_after_clear" = "unfocused_after_clear";
    page.guest.debugger.sendCommand = async (method: string, params?: Record<string, unknown>) => {
      if (
        method === "Runtime.callFunctionOn" &&
        String(params?.functionDeclaration ?? "").includes("activeElement")
      ) {
        return { result: { value: { status: postClearStatus } } };
      }
      return base(method, params);
    };
    let lostCaught: unknown;
    try {
      await adapter.execute("tab-1", "fill", ["@e2", "secret"]);
    } catch (error) {
      lostCaught = error;
    }
    expect(lostCaught).toBeInstanceOf(Error);
    if (lostCaught instanceof Error) {
      expect(lostCaught.name).toBe("Error");
      expect(lostCaught.message).toContain("lost focus after clearing value");
    }
    expect(page.calls.some((call) => call.method === "Input.insertText")).toBe(false);

    postClearStatus = "detached_after_clear";
    let detachedAfterClearCaught: unknown;
    try {
      await adapter.execute("tab-1", "fill", ["@e2", "secret"]);
    } catch (error) {
      detachedAfterClearCaught = error;
    }
    expect(detachedAfterClearCaught).toBeInstanceOf(Error);
    if (detachedAfterClearCaught instanceof Error) {
      expect(detachedAfterClearCaught.name).toBe("Error");
      expect(detachedAfterClearCaught.message).toContain("detached after clearing value");
    }
    adapter.dispose();
  });

  test("steps maps fill post-clear focus loss to outcome_unknown and pre-clear focus loss to step_failed", async () => {
    const runWithStatus = async (status: "unfocused" | "unfocused_after_clear") => {
      const page = createFakePage();
      const base = page.guest.debugger.sendCommand;
      let fills = 0;
      page.guest.debugger.sendCommand = async (method: string, params?: Record<string, unknown>) => {
        if (
          method === "Runtime.callFunctionOn" &&
          String(params?.functionDeclaration ?? "").includes("activeElement")
        ) {
          fills += 1;
          if (fills === 2) return { result: { value: { status } } };
        }
        return base(method, params);
      };
      const tab = newTabRecord({
        id: "tab-1",
        profileId: "default",
        sessionId: "sess-1",
        openerTabId: null,
        opener: undefined,
        activeScope: { kind: "home" },
        localRoot: null,
        localPdf: false
      });
      tab.revision = 2;
      Object.assign(tab, { guest: page.guest });
      const unexpected = (name: string): never => {
        throw new Error(`Unexpected ${name}`);
      };
      const manager = {
        requireTab: () => tab,
        hasSessionTab: () => true,
        listTabs: () => [],
        applyScope: () => {},
        noteAgentUse: () => {},
        closeTab: () => unexpected("closeTab"),
        navigate: () => unexpected("navigate"),
        selectTab: () => unexpected("selectTab"),
        createTab: () => unexpected("createTab"),
        openLocalPage: () => unexpected("openLocalPage"),
        acquireAgentActivity: () => () => {},
        reportAgentPointer: () => {},
        downloads: null,
        wake: () => undefined,
        permissions: {
          answer: () => unexpected("permission"),
          check: () => unexpected("permission check"),
          request: () => unexpected("permission request"),
          pageChanged: () => unexpected("permission page change"),
          end: () => unexpected("permission end"),
          forget: () => unexpected("forget permission")
        }
      };
      const adapter = new DirectCdpAdapter({ browserManager: manager });
      const host = createBrowserToolHost({ manager, adapter });
      await adapter.execute("tab-1", "snapshot", ["-i", "-c"]);
      const out = await host.execute({
        sessionId: "sess-1",
        operation: {
          type: "steps",
          tabRef: "tab-1",
          profileRef: "default",
          origin: "https://example.com",
          expectedRevision: 2,
          captureLearning: false,
          steps: [
            { action: "fill", target: { nodeRef: "@e2", exact: true }, value: "first" },
            { action: "fill", target: { nodeRef: "@e2", exact: true }, value: "second" }
          ]
        }
      });
      adapter.dispose();
      return out.data;
    };

    const preClear = await runWithStatus("unfocused");
    expect(preClear).toMatchObject({
      completed_steps: 1,
      stopped_reason: "step_failed",
      failed_step: 2
    });
    expect(fieldOf(preClear, "outcome_unknown")).toBeUndefined();

    const postClear = await runWithStatus("unfocused_after_clear");
    expect(postClear).toMatchObject({
      completed_steps: 1,
      stopped_reason: "outcome_unknown",
      outcome_unknown: true,
      failed_step: 2
    });
    expect(String(fieldOf(postClear, "failed_error"))).toContain("lost focus after clearing value");
  });

  test("isAttached checks ownership without attaching debugger and verifies isConnected", async () => {
    const page = createFakePage();
    const base = page.guest.debugger.sendCommand;
    let connected = true;
    page.guest.debugger.sendCommand = async (method: string, params?: Record<string, unknown>) => {
      if (
        method === "Runtime.callFunctionOn" &&
        String(params?.functionDeclaration ?? "").includes("isConnected")
      ) {
        return { result: { value: connected } };
      }
      return base(method, params);
    };
    const tab = { id: "tab-1", ownership: "agent", viewScale: 1, guest: page.guest };
    const adapter = new DirectCdpAdapter({
      browserManager: { requireTab: () => tab, acquireAgentActivity: () => () => {} }
    });
    await adapter.execute("tab-1", "snapshot", ["-i", "-c"]);

    connected = false;
    expect(await adapter.isAttached("tab-1", "@e2")).toBe(false);
    connected = true;
    expect(await adapter.isAttached("tab-1", "@e2")).toBe(true);

    page.guest.debugger.detach();
    page.calls.length = 0;
    tab.ownership = "user";
    expect(await adapter.isAttached("tab-1", "@e2")).toBe(false);
    expect(page.guest.debugger.isAttached()).toBe(false);
    expect(page.calls).toHaveLength(0);
    adapter.dispose();
  });

  test("withIsolatedRefs restores active refs after internal fallback snapshots and find matches shown names", async () => {
    const page = createFakePage();
    const base = page.guest.debugger.sendCommand;
    let axStep = 0;
    page.guest.debugger.sendCommand = async (method: string, params?: Record<string, unknown>) => {
      if (method === EXTRA_CDP.getFullAXTree) {
        axStep += 1;
        if (axStep === 2) {
          return {
            nodes: [
              {
                nodeId: "1",
                ignored: false,
                role: { value: "RootWebArea" },
                name: { value: "Changed" },
                childIds: ["2"]
              },
              {
                nodeId: "2",
                ignored: false,
                role: { value: "button" },
                name: { value: "Other" },
                backendDOMNodeId: 999,
                childIds: []
              }
            ]
          };
        }
      }
      return base(method, params);
    };
    const tab = { id: "tab-1", ownership: "agent", viewScale: 1, guest: page.guest };
    const adapter = new DirectCdpAdapter({
      browserManager: { requireTab: () => tab, acquireAgentActivity: () => () => {} }
    });
    await adapter.execute("tab-1", "snapshot", ["-i", "-c"]);

    await adapter.withIsolatedRefs("tab-1", async () => {
      await adapter.execute("tab-1", "snapshot", ["-i"]);
      expect(await adapter.execute("tab-1", "click", ["@e2"])).toEqual({
        success: false,
        error: "Unknown ref: @e2"
      });
    });

    page.calls.length = 0;
    expect(await adapter.execute("tab-1", "fill", ["@e2", "kept@example.com"])).toEqual({
      success: true,
      data: { filled: true }
    });
    expect(
      page.calls.find((call) => call.method === "DOM.resolveNode")?.params?.backendNodeId
    ).toBe(102);

    const foundByShownName = await adapter.execute("tab-1", "find", [
      "role",
      "button",
      "click",
      "--name",
      "Sign  in",
      "--exact"
    ]);
    expect(foundByShownName).toEqual({ success: true, data: { clicked: true } });
    adapter.dispose();
  });

  test("keeps CDP session attached across normal domain errors and detaches on transport error", async () => {
    const page = createFakePage();
    const base = page.guest.debugger.sendCommand;
    let mode: "ok" | "no_box" | "detached" | "transport" = "ok";
    page.guest.debugger.sendCommand = async (method: string, params?: Record<string, unknown>) => {
      if (mode === "no_box" && method === "Runtime.callFunctionOn") {
        return { result: { value: { x: 0, y: 0, width: 0, height: 0 } } };
      }
      if (mode === "detached" && method === "DOM.resolveNode") {
        throw new Error("Could not find node with given id");
      }
      if (mode === "transport" && method === "DOM.resolveNode") {
        throw new Error("Target closed");
      }
      return base(method, params);
    };
    const tab = { id: "tab-1", ownership: "agent", viewScale: 1, guest: page.guest };
    const adapter = new DirectCdpAdapter({
      browserManager: { requireTab: () => tab, acquireAgentActivity: () => () => {} }
    });
    await adapter.execute("tab-1", "snapshot", ["-i", "-c"]);

    mode = "no_box";
    await expect(adapter.execute("tab-1", "click", ["@e1"])).rejects.toThrow("no visible bounding box");
    expect(page.guest.debugger.isAttached()).toBe(true);

    mode = "detached";
    await expect(adapter.execute("tab-1", "fill", ["@e2", "x"])).rejects.toThrow("no longer attached");
    expect(page.guest.debugger.isAttached()).toBe(true);

    expect(await adapter.isAttached("tab-1", "@e2")).toBe(false);
    expect(page.guest.debugger.isAttached()).toBe(true);

    mode = "ok";
    expect(await adapter.isAttached("tab-1", "@e2")).toBe(true);

    await expect(
      adapter.execute("tab-1", "wait", ["--text", "missing-text", "--timeout", "120"])
    ).rejects.toThrow("Timed out waiting");
    expect(page.guest.debugger.isAttached()).toBe(true);

    mode = "transport";
    await expect(adapter.execute("tab-1", "fill", ["@e2", "x"])).rejects.toThrow("Target closed");
    expect(page.guest.debugger.isAttached()).toBe(false);
    adapter.dispose();
  });

  test("in-memory screenshot returns base64 without writing to disk", async () => {
    const page = createFakePage();
    const tab = { id: "tab-1", ownership: "agent", viewScale: 1, guest: page.guest };
    const adapter = new DirectCdpAdapter({
      browserManager: { requireTab: () => tab, acquireAgentActivity: () => () => {} }
    });
    const shot = await adapter.execute("tab-1", "screenshot", []);
    expect(shot).toEqual({
      success: true,
      data: { base64: Buffer.from("fake-png").toString("base64") }
    });
    adapter.dispose();
  });
});

describe("createBrowserToolHost upload errors", () => {
  test("upload target miss surfaces browser_action_failed with outcomeUnknown false instead of masking the error", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "arden-host-upload-"));
    const file = path.join(dir, "cv.pdf");
    await fs.writeFile(file, "pdf");
    try {
      const unexpected = (method: string): never => {
        throw new Error(`Unexpected browser call: ${method}`);
      };
      const tab = newTabRecord({
        id: "tab-1",
        profileId: "default",
        sessionId: "sess-1",
        openerTabId: null,
        opener: undefined,
        activeScope: { kind: "home" },
        localRoot: null,
        localPdf: false
      });
      tab.revision = 3;
      Object.assign(tab, {
        guest: {
          isDestroyed: () => false,
          getURL: () => "https://jobs.ashbyhq.com/example/application"
        }
      });
      const host = createBrowserToolHost({
        manager: {
          requireTab: () => tab,
          hasSessionTab: () => true,
          listTabs: () => [],
          applyScope: () => {},
          noteAgentUse: () => {},
          closeTab: () => unexpected("closeTab"),
          navigate: () => unexpected("navigate"),
          selectTab: () => unexpected("selectTab"),
          createTab: () => unexpected("createTab"),
          openLocalPage: () => unexpected("openLocalPage"),
          acquireAgentActivity: () => unexpected("acquireAgentActivity"),
          reportAgentPointer: () => unexpected("reportAgentPointer"),
          downloads: null,
          wake: () => undefined,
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
          execute: async () => ({
            success: false,
            error:
              'Target @e15 is not a file input element. Pick the file input ref (usually shown with value="No file chosen" or a filename) instead of its companion button.'
          }),
          release: () => {},
          endSession: async () => {}
        }
      });

      let caught: unknown;
      try {
        await host.execute({
          sessionId: "sess-1",
          operation: {
            type: "upload",
            tabRef: "tab-1",
            profileRef: "default",
            origin: "https://jobs.ashbyhq.com",
            expectedRevision: 3,
            nodeRef: "@e15",
            files: [file]
          }
        });
      } catch (error) {
        caught = error;
      }

      if (!(caught instanceof BrowserToolHostError)) {
        throw new Error(`Expected BrowserToolHostError, got ${String(caught)}`);
      }
      expect(caught.code).toBe("browser_action_failed");
      expect(caught.outcomeUnknown).toBe(false);
      expect(caught.message).toContain("Nothing was uploaded");
      expect(caught.message).toContain("not a file input element");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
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
