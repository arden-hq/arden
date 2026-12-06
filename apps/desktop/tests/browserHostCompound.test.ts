import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DirectCdpAdapter } from "../electron/browser-cdp-adapter.ts";
import { CdpDomainError } from "../electron/browser-cdp-dom.ts";
import { newTabRecord } from "../electron/browser-tab.cjs";
import { BrowserToolHostError } from "../electron/browser-tool-errors.cjs";
import { createBrowserToolHost } from "../electron/browser-tool-host.cjs";
import { parseOperation } from "../electron/browser-tool-operation.cjs";
import { actionMayNavigate, settlePage, watchNavigation } from "../electron/browser-settle.cjs";
import { createSiteSecrets } from "../electron/site-secrets.cjs";
import { fieldOf } from "../electron/unknown.cjs";

function dataOf(output: unknown, key: string): unknown {
  return fieldOf(fieldOf(output, "data"), key);
}

function obsOf(output: unknown): unknown {
  return fieldOf(output, "observation");
}

const WRITE_BASE = {
  tabRef: "tab-1",
  profileRef: "default",
  origin: "https://app.example.com",
  expectedRevision: 5
};

function snapReq(extra: Record<string, unknown> = {}) {
  return {
    sessionId: "sess-1",
    operation: { type: "snapshot", tabRef: "tab-1", mode: "interactive", maxChars: 8_000, ...extra }
  };
}

function actReq(extra: Record<string, unknown> = {}) {
  return {
    sessionId: "sess-1",
    operation: {
      type: "act",
      ...WRITE_BASE,
      action: "click",
      target: { nodeRef: "@e1", exact: true },
      ...extra
    }
  };
}

function stepsReq(steps: unknown[], extra: Record<string, unknown> = {}) {
  return {
    sessionId: "sess-1",
    operation: { type: "steps", ...WRITE_BASE, steps, ...extra }
  };
}

function createTestHost(options: {
  url?: string;
  loading?: boolean;
  inspect?: (code: string) => Promise<unknown>;
  executeJavaScript?: (code: string) => Promise<unknown>;
  adapterExecute?: (
    tabRef: string,
    command: string,
    args: string[],
    opts?: { signal?: AbortSignal }
  ) => Promise<unknown>;
  isAttached?: (tabRef: string, nodeRef: string) => Promise<boolean>;
  withIsolatedRefs?: <T>(tabRef: string, run: () => Promise<T>) => Promise<T>;
  readTarget?: () => Promise<{ context: string | null; crop: null }>;
  savedSecrets?: Array<{ origin: string; name: string; value: string }>;
  onTypedSecret?: (notice: { sessionId: string; origin: string }) => void;
} = {}) {
  let currentUrl = options.url ?? "https://app.example.com/form";
  let loading = options.loading ?? false;
  const inspectCalls: string[] = [];
  const activityEvents: Array<{ kind: "acquire" | "release"; action?: unknown }> = [];
  const adapterCalls: Array<{ command: string; args: string[] }> = [];
  const emitter = new EventEmitter();
  const framesInSubtree: unknown[] = [];
  const guest = Object.assign(emitter, {
    isDestroyed: () => false,
    isLoading: () => loading,
    getURL: () => currentUrl,
    getTitle: () => "Example",
    canGoBack: () => false,
    canGoForward: () => false,
    setIgnoreMenuShortcuts: () => {},
    mainFrame: {
      framesInSubtree
    },
    executeJavaScriptInIsolatedWorld: async (_world: number, scripts: Array<{ code: string }>) => {
      const code = scripts[0]?.code ?? "";
      inspectCalls.push(code);
      if (options.inspect) return options.inspect(code);
      return true;
    },
    executeJavaScript: async (code: string) => {
      if (options.executeJavaScript) return options.executeJavaScript(code);
      return "settled";
    }
  });
  guest.mainFrame.framesInSubtree = [guest.mainFrame];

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
  tab.revision = 5;
  Object.assign(tab, { guest });

  let activeCount = 0;
  let maxConcurrentHolds = 0;
  let dropsToZero = 0;
  let vaultDoc: unknown =
    options.savedSecrets === undefined ? null : { version: 1, secrets: options.savedSecrets };
  const secretsStore =
    options.savedSecrets === undefined
      ? null
      : createSiteSecrets({
          vault: {
            readDocument: async () => vaultDoc,
            writeDocument: async (_target, next) => {
              vaultDoc = structuredClone(next);
            }
          }
        });

  const shownTab = () => ({
    tab_ref: tab.id,
    profile_ref: tab.profileId,
    title: "Example",
    url: currentUrl,
    loading,
    sleeping: false,
    load_error: null,
    can_go_back: false,
    can_go_forward: false,
    favicon_url: null,
    selected: true,
    ownership: tab.ownership,
    revision: tab.revision,
    session_ref: tab.sessionId,
    agent_active: tab.agentActive,
    agent_action: tab.agentAction,
    agent_activity_sequence: 1,
    agent_activity_at: 1000,
    agent_released_at: 0,
    agent_pointer: null,
    permission_request: null
  });

  const unexpected = (name: string): never => {
    throw new Error(`Unexpected call: ${name}`);
  };

  const manager = {
    requireTab: () => tab,
    hasSessionTab: () => true,
    listTabs: () => [shownTab()],
    applyScope: () => {},
    noteAgentUse: () => {},
    closeTab: () => unexpected("closeTab"),
    navigate: async (_id: string, url: string) => {
      currentUrl = String(url);
      return shownTab();
    },
    selectTab: () => shownTab(),
    createTab: async (opts?: { url?: string }) => {
      currentUrl = String(opts?.url ?? "");
      return shownTab();
    },
    openLocalPage: () => unexpected("openLocalPage"),
    acquireAgentActivity: (_tabRef: string, action?: unknown) => {
      activeCount += 1;
      maxConcurrentHolds = Math.max(maxConcurrentHolds, activeCount);
      tab.agentActive = true;
      tab.agentAction = String(action ?? "Working");
      activityEvents.push({ kind: "acquire", action });
      let released = false;
      return () => {
        if (released) return;
        released = true;
        activeCount -= 1;
        activityEvents.push({ kind: "release" });
        if (activeCount === 0) {
          tab.agentActive = false;
          tab.agentAction = null;
          dropsToZero += 1;
        }
      };
    },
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

  const host = createBrowserToolHost({
    manager,
    adapter: {
      execute: async (tabRef, command, rawArgs, opts) => {
        const args = rawArgs ?? [];
        adapterCalls.push({ command, args });
        if (options.adapterExecute) return options.adapterExecute(tabRef, command, args, opts);
        if (command === "snapshot") {
          return {
            success: true,
            _boundary: { nonce: "untrusted-1", origin: new URL(currentUrl).origin },
            data: {
              snapshot: '- button "Submit" [ref=e1]',
              refs: { e1: { role: "button", name: "Submit" } }
            }
          };
        }
        return { success: true, data: { ok: true } };
      },
      ...(options.isAttached === undefined ? {} : { isAttached: options.isAttached }),
      ...(options.withIsolatedRefs === undefined ? {} : { withIsolatedRefs: options.withIsolatedRefs }),
      release: () => {},
      endSession: async () => {}
    },
    ...(options.readTarget === undefined ? {} : { readTarget: options.readTarget }),
    siteSecrets: () => secretsStore,
    onTypedSecret: options.onTypedSecret ?? (() => {})
  });

  return {
    host,
    manager,
    secretsStore,
    tab,
    guest,
    inspectCalls,
    adapterCalls,
    activityEvents,
    setUrl: (next: string) => {
      currentUrl = next;
    },
    setLoading: (next: boolean) => {
      loading = next;
    },
    metrics: () => ({ activeCount, maxConcurrentHolds, dropsToZero })
  };
}

describe("P0 learning.capture optimizations", () => {
  test("captureLearning false skips LEARNING_INSPECT and omits procedure_learning", async () => {
    const rig = createTestHost();
    const out = await rig.host.execute(snapReq({ captureLearning: false }));
    expect(rig.inspectCalls).toHaveLength(0);
    expect(dataOf(out, "procedure_learning")).toBeUndefined();
  });

  test("read-only snapshot runs LEARNING_INSPECT only once and fails closed", async () => {
    const safeRig = createTestHost({ inspect: async () => true });
    const safeOut = await safeRig.host.execute(snapReq());
    expect(safeRig.inspectCalls).toHaveLength(1);
    expect(dataOf(safeOut, "procedure_learning")).toEqual({ eligible: true });

    const sensitiveRig = createTestHost({ inspect: async () => false });
    const sensitiveOut = await sensitiveRig.host.execute(snapReq());
    expect(sensitiveRig.inspectCalls).toHaveLength(1);
    expect(dataOf(sensitiveOut, "procedure_learning")).toEqual({ eligible: false });
  });

  test("unknown lookAt fails closed without 1500ms did-stop-loading stall or second retry", async () => {
    const rig = createTestHost({ loading: true, inspect: () => new Promise(() => {}) });
    const started = Date.now();
    const out = await rig.host.execute(snapReq());
    const elapsed = Date.now() - started;
    expect(rig.inspectCalls).toHaveLength(1);
    expect(elapsed).toBeLessThan(600);
    expect(dataOf(out, "procedure_learning")).toEqual({ eligible: false, withheld: true });
  });

  test("LEARNING_INSPECT uses targeted selector + TreeWalker shadow walk", async () => {
    const rig = createTestHost();
    await rig.host.execute(snapReq());
    const script = rig.inspectCalls[0] ?? "";
    expect(script).toContain('input[type="password"],[autocomplete]');
    expect(script).not.toContain('querySelectorAll("*")');
    expect(script).toContain("createTreeWalker");
    expect(script).toContain("shadowRoot");
  });

  test("redirect during snapshot withholds procedure_learning and preserves prior sensitivity", async () => {
    const redirectRig = createTestHost({
      url: "https://bank.example/login",
      inspect: async () => true,
      adapterExecute: async (_tabRef, command) => {
        if (command === "snapshot") {
          redirectRig.setUrl("https://bank.example/home");
          redirectRig.guest.emit("did-navigate");
          return { success: true, data: { snapshot: '- textbox "Password" [ref=e1]', refs: {} } };
        }
        return { success: true, data: {} };
      }
    });
    expect(dataOf(await redirectRig.host.execute(snapReq()), "procedure_learning")).toEqual({
      eligible: false,
      withheld: true
    });

    let inspectStep = 0;
    const sensitiveRedirectRig = createTestHost({
      url: "https://bank.example/login",
      inspect: async () => {
        inspectStep += 1;
        return inspectStep > 1;
      },
      adapterExecute: async (_tabRef, command) => {
        if (command === "snapshot" && inspectStep >= 1) {
          sensitiveRedirectRig.setUrl("https://bank.example/home");
          sensitiveRedirectRig.guest.emit("did-navigate");
        }
        return { success: true, data: { snapshot: '- button "Ok" [ref=e1]', refs: {} } };
      }
    });
    expect(dataOf(await sensitiveRedirectRig.host.execute(snapReq()), "procedure_learning")).toEqual({
      eligible: false
    });
    expect(dataOf(await sensitiveRedirectRig.host.execute(snapReq()), "procedure_learning")).toEqual({
      eligible: false
    });
  });
});

describe("P0 single-IPC after snapshot, smart settle, and non-uncertain write invariant", () => {
  test("act with after holds one activity lock and returns observation + after_page", async () => {
    const rig = createTestHost();
    const out = await rig.host.execute(
      actReq({ after: { mode: "interactive", maxChars: 8_000, settle: "auto" } })
    );
    expect(rig.metrics().dropsToZero).toBe(1);
    expect(rig.adapterCalls.map((c) => c.command)).toEqual(["click", "snapshot"]);
    expect(obsOf(out)).toEqual({
      tabRef: "tab-1",
      revision: 6,
      targets: { "@e1": 'button "Submit"' }
    });
    expect(dataOf(out, "after_page")).toMatchObject({
      result: "Read browser tab tab-1.",
      data: {
        origin: "https://app.example.com",
        snapshot: { data: { snapshot: '- button "Submit" [ref=e1]' } }
      }
    });
  });

  test("after fallbackUnscoped retries unscoped on scoped failure, empty result, or URL change", async () => {
    let snapshotAttempts = 0;
    const rig = createTestHost({
      adapterExecute: async (_tabRef, command, args) => {
        if (command === "snapshot") {
          snapshotAttempts += 1;
          if (args.includes("-s")) return { success: true, data: { snapshot: "", refs: {} } };
          return {
            success: true,
            data: { snapshot: '- link "Home" [ref=e1]', refs: { e1: { role: "link", name: "Home" } } }
          };
        }
        return { success: true, data: { clicked: true } };
      }
    });
    const out = await rig.host.execute(
      actReq({
        after: { mode: "interactive", scope: "#modal", maxChars: 8_000, settle: "none", fallbackUnscoped: true }
      })
    );
    expect(snapshotAttempts).toBe(2);
    expect(fieldOf(obsOf(out), "targets")).toEqual({ "@e1": 'link "Home"' });

    const urlRig = createTestHost({
      adapterExecute: async (_tabRef, command) => {
        if (command === "click") {
          urlRig.setUrl("https://app.example.com/done");
          return { success: true, data: { clicked: true } };
        }
        return { success: true, data: { snapshot: '- heading "Done"', refs: {} } };
      }
    });
    await urlRig.host.execute(
      actReq({
        after: {
          mode: "interactive",
          scope: "#form",
          maxChars: 8_000,
          settle: "none",
          fallbackUnscoped: true,
          previousUrl: "https://app.example.com/form"
        }
      })
    );
    const snapCall = urlRig.adapterCalls.find((c) => c.command === "snapshot");
    expect(snapCall?.args).not.toContain("-s");
  });

  test("after retries once on stale_browser_snapshot in the same IPC", async () => {
    let snapshots = 0;
    const rig = createTestHost({
      adapterExecute: async (_tabRef, command) => {
        if (command === "snapshot") {
          snapshots += 1;
          if (snapshots === 1) rig.tab.revision += 1;
          return {
            success: true,
            data: { snapshot: '- button "Ok" [ref=e1]', refs: { e1: { role: "button", name: "Ok" } } }
          };
        }
        return { success: true, data: { clicked: true } };
      }
    });
    const out = await rig.host.execute(
      actReq({ after: { mode: "interactive", maxChars: 8_000, settle: "none" } })
    );
    expect(snapshots).toBe(2);
    expect(fieldOf(obsOf(out), "revision")).toBe(7);
    expect(dataOf(out, "page_error")).toBeUndefined();
  });

  test("trailing after snapshot failure never turns completed act or upload into outcomeUnknown", async () => {
    const rig = createTestHost({
      adapterExecute: async (_tabRef, command) => {
        if (command === "snapshot") throw new Error("AXTree unavailable");
        return { success: true, data: { clicked: true } };
      }
    });
    const out = await rig.host.execute(
      actReq({ after: { mode: "interactive", maxChars: 8_000, settle: "none" } })
    );
    expect(dataOf(out, "after_page")).toBeUndefined();
    expect(String(dataOf(out, "page_error"))).toContain("AXTree unavailable");

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "arden-upload-after-"));
    const file = path.join(dir, "doc.txt");
    await fs.writeFile(file, "hello");
    try {
      const uploadRig = createTestHost({
        adapterExecute: async (_tabRef, command) => {
          if (command === "snapshot") throw new Error("snapshot crashed");
          return { success: true, data: { uploaded: 1 } };
        }
      });
      const uploadOut = await uploadRig.host.execute({
        sessionId: "sess-1",
        operation: {
          type: "upload",
          ...WRITE_BASE,
          nodeRef: "@e1",
          files: [file],
          after: { mode: "interactive", maxChars: 8_000, settle: "none" }
        }
      });
      expect(String(dataOf(uploadOut, "page_error"))).toContain("snapshot crashed");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test("aborting during trailing after snapshot preserves confirmed mutation instead of throwing retryable cancel", async () => {
    const controller = new AbortController();
    const mutRig = createTestHost({
      adapterExecute: async (_tabRef, command) => {
        if (command === "snapshot") {
          controller.abort();
          throw new Error("aborted");
        }
        return { success: true, data: { clicked: true } };
      }
    });
    const out = await mutRig.host.execute(
      actReq({ after: { mode: "interactive", maxChars: 8_000, settle: "none" } }),
      { signal: controller.signal }
    );
    expect(dataOf(out, "after_page")).toBeUndefined();
    expect(typeof dataOf(out, "page_error")).toBe("string");

    const waitController = new AbortController();
    const waitRig = createTestHost({
      adapterExecute: async (_tabRef, command) => {
        if (command === "snapshot") {
          waitController.abort();
          throw new Error("aborted");
        }
        return { success: true, data: { waitedMs: 100 } };
      }
    });
    let waitCaught: unknown;
    try {
      await waitRig.host.execute(
        {
          sessionId: "sess-1",
          operation: {
            type: "wait",
            tabRef: "tab-1",
            condition: "time",
            value: "100",
            timeoutMs: 1_000,
            after: { mode: "interactive", maxChars: 8_000, settle: "none" }
          }
        },
        { signal: waitController.signal }
      );
    } catch (error) {
      waitCaught = error;
    }
    expect(waitCaught).toBeInstanceOf(BrowserToolHostError);
    if (waitCaught instanceof BrowserToolHostError) {
      expect(waitCaught.code).toBe("browser_cancelled");
      expect(waitCaught.retryable).toBe(true);
    }
  });

  test("target operation validates optional expectedRevision against tab revision", async () => {
    const rig = createTestHost();
    let caught: unknown;
    try {
      await rig.host.execute({
        sessionId: "sess-1",
        operation: { type: "target", tabRef: "tab-1", nodeRef: "@e1", expectedRevision: 4 }
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(BrowserToolHostError);
    if (caught instanceof BrowserToolHostError) {
      expect(caught.code).toBe("stale_browser_snapshot");
      expect(caught.retryable).toBe(true);
    }
    const ok = await rig.host.execute({
      sessionId: "sess-1",
      operation: { type: "target", tabRef: "tab-1", nodeRef: "@e1", expectedRevision: 5 }
    });
    expect(ok.result).toBe("Target read");

    const staleCaptureRig = createTestHost({
      readTarget: async () => {
        staleCaptureRig.tab.revision += 1;
        return { context: "stale", crop: null };
      }
    });
    await expect(
      staleCaptureRig.host.execute({
        sessionId: "sess-1",
        operation: { type: "target", tabRef: "tab-1", nodeRef: "@e1", expectedRevision: 5 }
      })
    ).rejects.toMatchObject({ code: "stale_browser_snapshot", retryable: true });

    const swappedGuestRig = createTestHost({
      readTarget: async () => {
        Object.assign(swappedGuestRig.tab, { guest: { ...swappedGuestRig.guest } });
        return { context: "swapped", crop: null };
      }
    });
    await expect(
      swappedGuestRig.host.execute({
        sessionId: "sess-1",
        operation: { type: "target", tabRef: "tab-1", nodeRef: "@e1", expectedRevision: 5 }
      })
    ).rejects.toMatchObject({ code: "stale_browser_snapshot", retryable: true });
  });

  test("download wait rejects after snapshot at parse time", () => {
    expect(() =>
      parseOperation({
        type: "wait",
        tabRef: "tab-1",
        condition: "download",
        timeoutMs: 5_000,
        after: { mode: "interactive", maxChars: 8_000 }
      })
    ).toThrow(BrowserToolHostError);
  });

  test("settlePage auto transitions immediately into dom-ready wait when navigation starts during probe", async () => {
    const guest = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      isLoading: () => false,
      executeJavaScript: () => new Promise(() => {})
    });
    const watcher = watchNavigation(guest);
    let settled = false;
    const waiting = settlePage(guest, {
      settle: "auto",
      isMutation: true,
      watcher
    }).then(() => {
      settled = true;
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(settled).toBe(false);
    guest.emit("did-start-navigation", { isSameDocument: false, isMainFrame: true });
    await new Promise((r) => setTimeout(r, 15));
    expect(settled).toBe(false);
    guest.emit("dom-ready");
    guest.emit("did-stop-loading");
    await waiting;
    expect(settled).toBe(true);
    watcher.dispose();
  });
});

describe("P0 compound steps operation", () => {
  test("rejects secret in steps and enforces bounds at parse time", () => {
    expect(() =>
      parseOperation({
        type: "steps",
        tabRef: "tab-1",
        profileRef: "default",
        origin: "https://app.example.com",
        expectedRevision: 1,
        steps: [
          {
            action: "fill",
            target: { nodeRef: "@e1", exact: true },
            secret: "password"
          }
        ]
      })
    ).toThrow("Secrets are not allowed in batched browser steps");

    expect(() =>
      parseOperation({
        type: "steps",
        tabRef: "tab-1",
        profileRef: "default",
        origin: "https://app.example.com",
        expectedRevision: 1,
        steps: []
      })
    ).toThrow(BrowserToolHostError);
  });

  test("executes multi-step batch in one activity hold and captures after_page", async () => {
    const rig = createTestHost({ isAttached: async () => true });
    const out = await rig.host.execute(
      stepsReq(
        [
          { action: "fill", target: { nodeRef: "@e1", exact: true }, value: "Ada" },
          { action: "fill", target: { nodeRef: "@e2", exact: true }, value: "ada@example.com" },
          { action: "click", target: { nodeRef: "@e3", exact: true } }
        ],
        { after: { mode: "interactive", maxChars: 8_000, settle: "auto" } }
      )
    );
    expect(rig.metrics().dropsToZero).toBe(1);
    expect(rig.adapterCalls.map((c) => c.command)).toEqual(["fill", "fill", "click", "snapshot"]);
    expect(dataOf(out, "completed_steps")).toBe(3);
    expect(dataOf(out, "total_steps")).toBe(3);
    expect(dataOf(out, "stopped_reason")).toBeUndefined();
    expect(fieldOf(obsOf(out), "revision")).toBe(6);
    expect(dataOf(out, "after_page")).toBeDefined();
  });

  test("stops cleanly with stopped_reason navigated when URL changes mid-batch", async () => {
    const rig = createTestHost({
      isAttached: async () => true,
      adapterExecute: async (_tabRef, command) => {
        if (command === "click") {
          rig.setUrl("https://other.example.org/checkout");
          return { success: true, data: { clicked: true } };
        }
        if (command === "snapshot") {
          return {
            success: true,
            data: { snapshot: '- button "Confirm" [ref=e1]', refs: { e1: { role: "button", name: "Confirm" } } }
          };
        }
        return { success: true, data: { ok: true } };
      }
    });
    const out = await rig.host.execute(
      stepsReq(
        [
          { action: "click", target: { nodeRef: "@e1", exact: true } },
          { action: "fill", target: { nodeRef: "@e2", exact: true }, value: "stale" }
        ],
        { after: { mode: "interactive", maxChars: 8_000 } }
      )
    );
    expect(rig.adapterCalls.map((c) => c.command)).toEqual(["click", "snapshot"]);
    expect(dataOf(out, "completed_steps")).toBe(1);
    expect(dataOf(out, "total_steps")).toBe(2);
    expect(dataOf(out, "stopped_reason")).toBe("navigated");
    expect(fieldOf(obsOf(out), "targets")).toEqual({ "@e1": 'button "Confirm"' });
  });

  test("stops cleanly with target_detached when nodeRef detaches before step i > 0", async () => {
    const rig = createTestHost({ isAttached: async (_tabRef, nodeRef) => nodeRef !== "@e2" });
    const out = await rig.host.execute(
      stepsReq(
        [
          { action: "fill", target: { nodeRef: "@e1", exact: true }, value: "first" },
          { action: "click", target: { nodeRef: "@e2", exact: true } }
        ],
        { after: { mode: "interactive", maxChars: 8_000, settle: "none" } }
      )
    );
    expect(rig.adapterCalls.map((c) => c.command)).toEqual(["fill", "snapshot"]);
    expect(dataOf(out, "completed_steps")).toBe(1);
    expect(dataOf(out, "stopped_reason")).toBe("target_detached");
    expect(dataOf(out, "after_page")).toBeDefined();
  });

  test("stops cleanly with step_failed on domain error and still captures after_page", async () => {
    const rig = createTestHost({
      isAttached: async () => true,
      adapterExecute: async (_tabRef, command) => {
        if (command === "click") return { success: false, error: "Unknown ref: @e2" };
        if (command === "snapshot") {
          return {
            success: true,
            data: { snapshot: '- button "Retry" [ref=e1]', refs: { e1: { role: "button", name: "Retry" } } }
          };
        }
        return { success: true, data: { filled: true } };
      }
    });
    const out = await rig.host.execute(
      stepsReq(
        [
          { action: "fill", target: { nodeRef: "@e1", exact: true }, value: "ok" },
          { action: "click", target: { nodeRef: "@e2", exact: true } }
        ],
        { after: { mode: "interactive", maxChars: 8_000, settle: "none" } }
      )
    );
    expect(dataOf(out, "completed_steps")).toBe(1);
    expect(dataOf(out, "failed_step")).toBe(2);
    expect(String(dataOf(out, "failed_error"))).toContain("Unknown ref: @e2");
    expect(dataOf(out, "stopped_reason")).toBe("step_failed");
    expect(dataOf(out, "after_page")).toBeDefined();
  });

  test("refuses typed vault secret on any step before bumping revision and aborts on user takeover", async () => {
    const notices: Array<{ sessionId: string; origin: string }> = [];
    const rig = createTestHost({
      savedSecrets: [{ origin: "https://app.example.com", name: "password", value: "s3cr3t!" }],
      onTypedSecret: (notice) => notices.push(notice),
      isAttached: async () => true
    });
    await expect(
      rig.host.execute(
        stepsReq([
          { action: "fill", target: { nodeRef: "@e1", exact: true }, value: "ada" },
          { action: "fill", target: { nodeRef: "@e2", exact: true }, value: "s3cr3t!" }
        ])
      )
    ).rejects.toThrow("Arden did not type this text");
    expect(notices).toEqual([{ sessionId: "sess-1", origin: "https://app.example.com" }]);
    expect(rig.tab.revision).toBe(5);
    expect(rig.adapterCalls).toHaveLength(0);

    const takeoverRig = createTestHost({
      isAttached: async () => true,
      adapterExecute: async (_tabRef, command) => {
        if (command === "fill") takeoverRig.tab.ownership = "user";
        return { success: true, data: { filled: true } };
      }
    });
    const partial = await takeoverRig.host.execute(
      stepsReq([
        { action: "fill", target: { nodeRef: "@e1", exact: true }, value: "ada" },
        { action: "click", target: { nodeRef: "@e2", exact: true } }
      ])
    );
    expect(dataOf(partial, "completed_steps")).toBe(1);
    expect(dataOf(partial, "stopped_reason")).toBe("step_failed");
    expect(dataOf(partial, "failed_step")).toBe(2);
    expect(dataOf(partial, "outcome_unknown")).toBeUndefined();
    expect(String(dataOf(partial, "failed_error"))).toContain("Browser control belongs to the user");

    const lateVaultRig = createTestHost({
      savedSecrets: [{ origin: "https://app.example.com", name: "password", value: "s3cr3t!" }],
      isAttached: async () => true,
      adapterExecute: async (_tabRef, command) => {
        if (command === "click") {
          await lateVaultRig.secretsStore?.save({
            origin: "https://app.example.com",
            name: "late",
            value: "later"
          });
        }
        return { success: true, data: { ok: true } };
      }
    });
    const lateVaultPartial = await lateVaultRig.host.execute(
      stepsReq([
        { action: "click", target: { nodeRef: "@e1", exact: true } },
        { action: "fill", target: { nodeRef: "@e2", exact: true }, value: "later" }
      ])
    );
    expect(dataOf(lateVaultPartial, "completed_steps")).toBe(1);
    expect(dataOf(lateVaultPartial, "stopped_reason")).toBe("step_failed");
    expect(dataOf(lateVaultPartial, "failed_step")).toBe(2);
    expect(dataOf(lateVaultPartial, "outcome_unknown")).toBeUndefined();
    expect(String(dataOf(lateVaultPartial, "failed_error"))).toContain("Arden did not type");
  });

  test("handles error and abort during adapter.isAttached cleanly inside steps", async () => {
    const errorRig = createTestHost({
      isAttached: async () => {
        throw new Error("Node lookup timed out");
      }
    });
    const out = await errorRig.host.execute(
      stepsReq(
        [
          { action: "fill", target: { nodeRef: "@e1", exact: true }, value: "ada" },
          { action: "click", target: { nodeRef: "@e2", exact: true } }
        ],
        { after: { mode: "interactive", maxChars: 8_000, settle: "none" } }
      )
    );
    expect(dataOf(out, "completed_steps")).toBe(1);
    expect(dataOf(out, "stopped_reason")).toBe("target_detached");
    expect(dataOf(out, "after_page")).toBeDefined();

    const controller = new AbortController();
    const abortRig = createTestHost({
      isAttached: async () => {
        controller.abort();
        throw new Error("This operation was aborted");
      }
    });
    const abortedPartial = await abortRig.host.execute(
      stepsReq([
        { action: "fill", target: { nodeRef: "@e1", exact: true }, value: "ada" },
        { action: "click", target: { nodeRef: "@e2", exact: true } }
      ]),
      { signal: controller.signal }
    );
    expect(dataOf(abortedPartial, "completed_steps")).toBe(1);
    expect(dataOf(abortedPartial, "stopped_reason")).toBe("cancelled");
    expect(dataOf(abortedPartial, "failed_step")).toBe(2);
    expect(dataOf(abortedPartial, "outcome_unknown")).toBeUndefined();

    const preController = new AbortController();
    preController.abort();
    let caught: unknown;
    try {
      await errorRig.host.execute(
        stepsReq([{ action: "fill", target: { nodeRef: "@e1", exact: true }, value: "ada" }], {
          expectedRevision: 6
        }),
        { signal: preController.signal }
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(BrowserToolHostError);
    if (caught instanceof BrowserToolHostError) {
      expect(caught.code).toBe("browser_cancelled");
      expect(caught.retryable).toBe(true);
    }
  });

  test("steps distinguishes CdpDomainError step_failed from post-dispatch outcome_unknown and probes deferred navigation", async () => {
    const twoSteps = [
      { action: "fill", target: { nodeRef: "@e1", exact: true }, value: "ada" },
      { action: "click", target: { nodeRef: "@e2", exact: true } }
    ];
    const domainRig = createTestHost({
      isAttached: async () => true,
      adapterExecute: async (_tabRef, command) => {
        if (command === "click") throw new CdpDomainError("Element has no visible bounding box");
        return { success: true, data: { filled: true } };
      }
    });
    const domainOut = await domainRig.host.execute(stepsReq(twoSteps));
    expect(dataOf(domainOut, "completed_steps")).toBe(1);
    expect(dataOf(domainOut, "stopped_reason")).toBe("step_failed");
    expect(dataOf(domainOut, "outcome_unknown")).toBeUndefined();

    const transportRig = createTestHost({
      isAttached: async () => true,
      adapterExecute: async (_tabRef, command) => {
        if (command === "click") throw new Error("Target closed");
        return { success: true, data: { filled: true } };
      }
    });
    const unknownOut = await transportRig.host.execute(stepsReq(twoSteps));
    expect(dataOf(unknownOut, "completed_steps")).toBe(1);
    expect(dataOf(unknownOut, "stopped_reason")).toBe("outcome_unknown");
    expect(dataOf(unknownOut, "outcome_unknown")).toBe(true);
    expect(dataOf(unknownOut, "failed_step")).toBe(2);

    expect(actionMayNavigate({ action: "check" })).toBe(true);
    expect(actionMayNavigate({ action: "uncheck" })).toBe(true);
    const deferredNavRig = createTestHost({
      isAttached: async () => true,
      adapterExecute: async (_tabRef, command) => {
        if (command === "check") {
          setTimeout(() => deferredNavRig.guest.emit("did-navigate-in-page"), 15);
        }
        return { success: true, data: { ok: true } };
      }
    });
    const navOut = await deferredNavRig.host.execute(
      stepsReq([
        { action: "check", target: { nodeRef: "@e1", exact: true } },
        { action: "fill", target: { nodeRef: "@e2", exact: true }, value: "never-typed" }
      ])
    );
    expect(deferredNavRig.adapterCalls.map((c) => c.command)).toEqual(["check"]);
    expect(dataOf(navOut, "completed_steps")).toBe(1);
    expect(dataOf(navOut, "stopped_reason")).toBe("navigated");

    const fallbackNavRig = createTestHost({
      withIsolatedRefs: async (_tabRef, run) => run(),
      adapterExecute: async (_tabRef, command) => {
        if (command === "find") return { success: false, error: "No element found with role button" };
        if (command === "snapshot") {
          fallbackNavRig.setUrl("https://evil.example/phish");
          return {
            success: true,
            data: { snapshot: '- button "Sign in" [ref=e1]', refs: { e1: { role: "button", name: "Sign in" } } }
          };
        }
        return { success: true, data: { clicked: true } };
      }
    });
    await expect(
      fallbackNavRig.host.execute(
        actReq({ target: { kind: "role", value: "button", name: "Sign in", exact: true } })
      )
    ).rejects.toMatchObject({ code: "browser_grant_mismatch" });
    expect(fallbackNavRig.adapterCalls.map((c) => c.command)).toEqual(["find", "snapshot"]);

    const fallbackRevRig = createTestHost({
      withIsolatedRefs: async (_tabRef, run) => run(),
      adapterExecute: async (_tabRef, command) => {
        if (command === "find") return { success: false, error: "No element found with role button" };
        if (command === "snapshot") {
          fallbackRevRig.tab.revision += 1;
          return {
            success: true,
            data: { snapshot: '- button "Sign in" [ref=e1]', refs: { e1: { role: "button", name: "Sign in" } } }
          };
        }
        return { success: true, data: { clicked: true } };
      }
    });
    await expect(
      fallbackRevRig.host.execute(
        actReq({ target: { kind: "role", value: "button", name: "Sign in", exact: true } })
      )
    ).rejects.toMatchObject({ code: "stale_browser_snapshot", retryable: true });
    expect(fallbackRevRig.adapterCalls.map((c) => c.command)).toEqual(["find", "snapshot"]);
  });

  test("steps rechecks revision after async preflight before dispatching step 0", async () => {
    const rig = createTestHost({
      savedSecrets: [{ origin: "https://app.example.com", name: "password", value: "s3cr3t!" }]
    });
    const originalGetUrl = rig.guest.getURL;
    let reads = 0;
    rig.guest.getURL = () => {
      reads += 1;
      if (reads === 2) rig.tab.revision += 1;
      return originalGetUrl();
    };
    let caught: unknown;
    try {
      await rig.host.execute(
        stepsReq([{ action: "fill", target: { nodeRef: "@e1", exact: true }, value: "ada" }])
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(BrowserToolHostError);
    if (caught instanceof BrowserToolHostError) {
      expect(caught.code).toBe("stale_browser_snapshot");
    }
    expect(rig.adapterCalls).toHaveLength(0);
  });

  test("waitOnTab timeout gives headroom so DirectCdpAdapter keeps CDP session attached", async () => {
    let attached = false;
    let detachCount = 0;
    const debuggerApi = Object.assign(new EventEmitter(), {
      isAttached: () => attached,
      attach: () => {
        attached = true;
      },
      detach: () => {
        attached = false;
        detachCount += 1;
      },
      sendCommand: async (method: string) => {
        if (method === "Emulation.setFocusEmulationEnabled") return {};
        if (method === "Target.getTargetInfo") return { targetInfo: { targetId: "T-wait" } };
        if (method === "Runtime.evaluate") return { result: { value: false } };
        return {};
      }
    });
    const rig = createTestHost({ url: "https://app.example.com/wait" });
    Object.assign(rig.guest, { debugger: debuggerApi });
    const adapter = new DirectCdpAdapter({ browserManager: rig.manager });
    const host = createBrowserToolHost({ manager: rig.manager, adapter });
    await expect(
      host.execute({
        sessionId: "sess-1",
        operation: {
          type: "wait",
          tabRef: "tab-1",
          condition: "text",
          value: "never-appears",
          timeoutMs: 120,
          captureLearning: false
        }
      })
    ).rejects.toMatchObject({ code: "browser_wait_failed" });
    expect(attached).toBe(true);
    expect(detachCount).toBe(0);
    adapter.dispose();
  });
});
