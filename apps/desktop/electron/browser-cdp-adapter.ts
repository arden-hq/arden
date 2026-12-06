import crypto from "node:crypto";
import { errorText, fieldOf } from "./unknown.cjs";
import { cutText } from "./vendor/std.cjs";
import {
  buildSnapshot,
  captureScreenshotToFile,
  CdpAbortError,
  CdpDomainError,
  inProcessRefs,
  elementTarget,
  resolveElementBox,
  resolveObjectId,
  type CdpDebugger,
  type FrameSessions,
  type RefEntry
} from "./browser-cdp-dom.ts";
import {
  dispatchElementAction,
  dispatchKeyPress,
  dispatchScroll,
  findAndAct,
  waitForCondition,
  type AgentInputEvent,
  type ElementActionKind
} from "./browser-cdp-input.ts";

interface CdpPage {
  isDestroyed(): boolean;
  getURL(): string;
  debugger: CdpDebugger;
}

interface AdapterTab {
  readonly id: string;
  readonly ownership: string;
  readonly viewScale: number;
  readonly guest: CdpPage | null;
}

interface AdapterBrowserManager {
  requireTab(tabRef: string): AdapterTab;
  acquireAgentActivity(tabRef: string, action?: unknown): () => void;
  reportAgentPointer?(tabRef: string, event?: AgentInputEvent): void;
}

interface ExecuteOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly maxOutputChars?: number;
}

interface DirectCdpSession {
  readonly targetId: string;
  readonly debuggerApi: CdpDebugger;
  readonly frameSessions: FrameSessions;
  readonly close: () => void;
}

interface StoppableCdpSession extends DirectCdpSession {
  readonly unstoppable: CdpDebugger;
}

const COMMAND = {
  check: "check",
  click: "click",
  dblclick: "dblclick",
  fill: "fill",
  find: "find",
  focus: "focus",
  hover: "hover",
  press: "press",
  read: "read",
  screenshot: "screenshot",
  scroll: "scroll",
  select: "select",
  snapshot: "snapshot",
  type: "type",
  uncheck: "uncheck",
  upload: "upload",
  wait: "wait"
} as const;
type BrowserCommand = (typeof COMMAND)[keyof typeof COMMAND];

const ALLOWED_COMMANDS: ReadonlySet<string> = new Set(Object.values(COMMAND));
const ELEMENT_ACTIONS: Readonly<Record<string, ElementActionKind>> = {
  check: "check",
  click: "click",
  dblclick: "dblclick",
  fill: "fill",
  focus: "focus",
  hover: "hover",
  select: "select",
  type: "type",
  uncheck: "uncheck",
  upload: "upload"
};

function pageOrigin(page: CdpPage | null): string {
  try {
    return new URL(page?.getURL() ?? "").origin;
  } catch {
    return "null";
  }
}

const HANDED_OVER = "This browser tab belongs to the user";
const handedOver = new WeakSet<object>();
const liveSessions = new WeakMap<object, Set<() => void>>();

export function handOver(webContents: object): void {
  handedOver.add(webContents);
  for (const close of liveSessions.get(webContents) ?? []) close();
}

async function openDirectCdpSession(
  webContents: Pick<CdpPage, "isDestroyed" | "debugger"> | null | undefined,
  options: { onClose?: () => void } = {}
): Promise<DirectCdpSession> {
  if (!webContents || webContents.isDestroyed()) throw new Error("browser tab is unavailable");
  if (handedOver.has(webContents)) throw new Error(HANDED_OVER);
  const debuggerApi = webContents.debugger;
  let attachedHere = false;
  if (!debuggerApi.isAttached()) {
    debuggerApi.attach("1.3");
    attachedHere = true;
  }
  await debuggerApi.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
  const targetInfo = fieldOf(await debuggerApi.sendCommand("Target.getTargetInfo"), "targetInfo");
  const targetId = fieldOf(targetInfo, "targetId");
  if (typeof targetId !== "string") {
    if (attachedHere && debuggerApi.isAttached()) debuggerApi.detach();
    throw new Error("browser tab target is unavailable");
  }
  let closed = false;
  const onDetach = (): void => close();
  const close = (): void => {
    if (closed) return;
    closed = true;
    liveSessions.get(webContents)?.delete(close);
    debuggerApi.off("detach", onDetach);
    if (attachedHere && debuggerApi.isAttached()) debuggerApi.detach();
    options.onClose?.();
  };
  debuggerApi.on("detach", onDetach);
  const group = liveSessions.get(webContents) ?? new Set<() => void>();
  liveSessions.set(webContents, group);
  group.add(close);
  if (handedOver.has(webContents)) {
    close();
    throw new Error(HANDED_OVER);
  }
  return { targetId, debuggerApi, frameSessions: new Map(), close };
}

function stoppableDebugger(debuggerApi: CdpDebugger, signal: AbortSignal): CdpDebugger {
  return {
    attach: (protocolVersion) => debuggerApi.attach(protocolVersion),
    detach: () => debuggerApi.detach(),
    isAttached: () => debuggerApi.isAttached(),
    on: (event, listener) => debuggerApi.on(event, listener),
    off: (event, listener) => debuggerApi.off(event, listener),
    sendCommand: async (method, params, sessionId) => {
      if (signal.aborted) {
        throw new CdpAbortError(errorText(signal.reason, "This operation was aborted"), {
          cause: signal.reason
        });
      }
      return debuggerApi.sendCommand(method, params, sessionId);
    }
  };
}

function titleCaseAction(value: unknown): string {
  const label = String(value ?? "")
    .replaceAll(/[-_]+/g, " ")
    .trim();
  const first = label.charAt(0);
  return first ? `${first.toUpperCase()}${label.slice(1)}` : "Working";
}

function describeFind(args: readonly string[]): string {
  const action = args[2] ?? "interact";
  const nameIndex = args.indexOf("--name");
  const target = nameIndex >= 0 ? args[nameIndex + 1] : args[1];
  const verb = titleCaseAction(
    action === COMMAND.dblclick ? "double-clicking" : `${action}ing`
  ).replace("Typeing", "Typing");
  return target ? `${verb} ${cutText(String(target), 80)}` : verb;
}

const COMMAND_ACTIVITY: ReadonlyMap<string, (args: readonly string[]) => string> = new Map([
  [COMMAND.find, describeFind],
  [COMMAND.snapshot, () => "Reading page"],
  [COMMAND.read, () => "Reading page"],
  [COMMAND.screenshot, () => "Capturing page"],
  [COMMAND.upload, () => "Uploading file"],
  [COMMAND.scroll, (args) => `Scrolling ${args[0] ?? "page"}`],
  [COMMAND.wait, () => "Waiting for page"],
  [COMMAND.press, (args) => `Pressing ${cutText(String(args[0] ?? "key"), 32)}`],
  [COMMAND.dblclick, () => "Double-clicking"],
  [COMMAND.click, () => "Clicking"],
  [COMMAND.fill, () => "Filling field"],
  [COMMAND.type, () => "Typing"]
]);

function describeAgentActivity(command: string, args: readonly string[] = []): string {
  const describe = COMMAND_ACTIVITY.get(command);
  return describe ? describe(args) : titleCaseAction(command);
}

export class DirectCdpAdapter {
  readonly #browserManager: AdapterBrowserManager;
  readonly #sessions = new Map<string, DirectCdpSession>();
  readonly #refs = new Map<string, Map<string, RefEntry>>();
  readonly #refReleases = new Map<string, number>();
  readonly #active = new Map<string, AbortController>();

  constructor({ browserManager }: { browserManager: AdapterBrowserManager }) {
    this.#browserManager = browserManager;
  }

  async initialize(): Promise<void> {}

  async box(
    tabRef: string,
    nodeRef: string,
    { signal }: { signal?: AbortSignal } = {}
  ): Promise<Record<string, unknown>> {
    if (!/^@e[1-9][0-9]*$/.test(nodeRef)) throw new Error("Invalid browser node ref");
    const tab = this.#browserManager.requireTab(tabRef);
    const entry = this.#refs.get(tabRef)?.get(nodeRef);
    if (!entry) return { success: false, error: `Unknown ref: ${nodeRef}` };
    return this.#withTab(tabRef, tab, signal, 10_000, async (session) => {
      const rect = await resolveElementBox(elementTarget(session.debuggerApi, entry));
      if (!rect) return { success: false, error: `No element found for ${nodeRef}` };
      return { success: true, data: rect };
    });
  }

  async isAttached(
    tabRef: string,
    nodeRef: string,
    { signal }: { signal?: AbortSignal } = {}
  ): Promise<boolean> {
    if (!/^@e[1-9][0-9]*$/.test(nodeRef)) return false;
    const tab = this.#browserManager.requireTab(tabRef);
    if (
      tab.ownership !== "agent" ||
      tab.guest === null ||
      tab.guest.isDestroyed() ||
      handedOver.has(tab.guest)
    ) {
      return false;
    }
    const entry = this.#refs.get(tabRef)?.get(nodeRef);
    if (!entry) return false;
    const reply = await this.#withTab(tabRef, tab, signal, 5_000, async (session) => {
      try {
        const dom = elementTarget(session.debuggerApi, entry).dom;
        const objectId = await resolveObjectId(dom, entry.backendNodeId);
        const checked = await dom.sendCommand("Runtime.callFunctionOn", {
          objectId,
          functionDeclaration: "function () { return Boolean(this.isConnected); }",
          returnByValue: true
        });
        return { success: fieldOf(fieldOf(checked, "result"), "value") === true };
      } catch (error) {
        if (error instanceof CdpAbortError) throw error;
        return { success: false };
      }
    });
    return reply.success === true;
  }

  async withIsolatedRefs<T>(tabRef: string, run: () => Promise<T>): Promise<T> {
    const releaseEpoch = this.#refReleases.get(tabRef) ?? 0;
    const sessionBefore = this.#sessions.get(tabRef);
    const saved = this.#refs.get(tabRef);
    const backup = saved === undefined ? undefined : new Map(saved);
    try {
      return await run();
    } finally {
      if ((this.#refReleases.get(tabRef) ?? 0) === releaseEpoch) {
        if (backup === undefined) {
          this.#refs.delete(tabRef);
        } else if (this.#sessions.get(tabRef) !== sessionBefore) {
          this.#refs.set(tabRef, inProcessRefs(backup));
        } else {
          this.#refs.set(tabRef, backup);
        }
      }
    }
  }

  async execute(
    tabRef: string,
    command: string,
    args: string[] = [],
    { signal, timeoutMs = 30_000, maxOutputChars = 50_000 }: ExecuteOptions = {}
  ): Promise<unknown> {
    if (!ALLOWED_COMMANDS.has(command))
      throw new Error(`Browser command is not allowed: ${command}`);
    if (
      !Array.isArray(args) ||
      args.some((value) => typeof value !== "string" || value.includes("\0"))
    ) {
      throw new Error("Browser command arguments must be strings");
    }
    if (!Number.isInteger(maxOutputChars) || maxOutputChars < 1_000 || maxOutputChars > 50_000) {
      throw new Error("Browser max output must be an integer between 1000 and 50000 characters");
    }
    const tab = this.#browserManager.requireTab(tabRef);
    if (tab.ownership !== "agent")
      throw new Error("Browser control belongs to the user; resume agent control first");
    const releaseActivity = this.#browserManager.acquireAgentActivity(
      tabRef,
      describeAgentActivity(command, args)
    );
    try {
      const cmd = command as BrowserCommand;
      return await this.#withTab(tabRef, tab, signal, timeoutMs, (session, activeSignal) =>
        this.#dispatch(tabRef, tab, session, cmd, args, activeSignal)
      );
    } finally {
      releaseActivity();
    }
  }

  async #withTab(
    tabRef: string,
    tab: AdapterTab,
    signal: AbortSignal | undefined,
    timeoutMs: number,
    run: (
      session: StoppableCdpSession,
      activeSignal: AbortSignal
    ) => Promise<Record<string, unknown>>
  ): Promise<Record<string, unknown>> {
    const controller = new AbortController();
    const abort = (): void => controller.abort(signal?.reason);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    const timeout = setTimeout(abort, Math.min(Math.max(timeoutMs, 100), 65_000));
    timeout.unref?.();
    this.#active.set(tabRef, controller);
    try {
      controller.signal.throwIfAborted();
      const session = await this.#sessionFor(tabRef, tab);
      controller.signal.throwIfAborted();
      return await run(
        {
          ...session,
          debuggerApi: stoppableDebugger(session.debuggerApi, controller.signal),
          unstoppable: session.debuggerApi
        },
        controller.signal
      );
    } catch (error) {
      const keepSession =
        error instanceof CdpDomainError &&
        !controller.signal.aborted &&
        tab.ownership === "agent" &&
        tab.guest !== null &&
        !tab.guest.isDestroyed() &&
        !handedOver.has(tab.guest) &&
        tab.guest.debugger.isAttached();
      if (!keepSession) {
        this.#sessions.get(tabRef)?.close();
        this.#sessions.delete(tabRef);
        this.#forgetOutOfProcessRefs(tabRef);
      }
      const message = cutText(errorText(error, "Browser CDP command failed"), 2_000);
      if (error instanceof CdpDomainError) throw new CdpDomainError(message);
      throw new Error(message);
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abort);
      if (this.#active.get(tabRef) === controller) this.#active.delete(tabRef);
    }
  }

  async #dispatch(
    tabRef: string,
    tab: AdapterTab,
    session: StoppableCdpSession,
    command: BrowserCommand,
    args: readonly string[],
    signal: AbortSignal
  ): Promise<Record<string, unknown>> {
    const onInput = (event: AgentInputEvent): void =>
      this.#browserManager.reportAgentPointer?.(tabRef, event);
    if (command === COMMAND.snapshot || command === COMMAND.read) {
      const result = await buildSnapshot(session.debuggerApi, session.frameSessions, args);
      if (signal.aborted) throw new Error("Browser action was cancelled");
      this.#refs.set(tabRef, result.refEntries);
      return {
        success: true,
        _boundary: {
          nonce: `untrusted-${crypto.randomBytes(8).toString("hex")}`,
          origin: pageOrigin(tab.guest)
        },
        data: { snapshot: result.snapshot, refs: result.refs }
      };
    }
    if (command === COMMAND.screenshot) {
      const data = await captureScreenshotToFile(
        session.debuggerApi,
        args,
        this.#refs.get(tabRef) ?? new Map(),
        session.unstoppable
      );
      return { success: true, data };
    }
    if (command === COMMAND.press) {
      return { success: true, data: await dispatchKeyPress(session.debuggerApi, args[0] ?? "") };
    }
    if (command === COMMAND.scroll) {
      return {
        success: true,
        data: await dispatchScroll(session.debuggerApi, args, tab.viewScale, onInput)
      };
    }
    if (command === COMMAND.find) {
      return findAndAct(session.debuggerApi, session.frameSessions, args, {
        viewScale: tab.viewScale,
        onInput
      });
    }
    if (command === COMMAND.wait) {
      const guest = tab.guest;
      return {
        success: true,
        data: await waitForCondition(
          session.debuggerApi,
          () => (guest && !guest.isDestroyed() ? guest.getURL() : ""),
          args,
          signal
        )
      };
    }
    const elementAction = ELEMENT_ACTIONS[command];
    if (elementAction !== undefined) {
      const nodeRef = args[0] ?? "";
      const entry = this.#refs.get(tabRef)?.get(nodeRef);
      if (!entry) return { success: false, error: `Unknown ref: ${nodeRef}` };
      try {
        const data = await dispatchElementAction(
          elementTarget(session.debuggerApi, entry),
          elementAction,
          args.slice(1),
          { viewScale: tab.viewScale, onInput }
        );
        return { success: true, data };
      } catch (error) {
        if (elementAction === "upload" && /not a file input/iu.test(errorText(error, ""))) {
          return {
            success: false,
            error: `Target ${nodeRef} is not a file input element. Pick the file input ref (usually shown with value="No file chosen" or a filename) instead of its companion button.`
          };
        }
        throw error;
      }
    }
    return { success: false, error: `Unsupported browser command: ${command}` };
  }

  async #sessionFor(tabRef: string, tab: AdapterTab): Promise<DirectCdpSession> {
    const cached = this.#sessions.get(tabRef);
    if (cached && tab.guest && !tab.guest.isDestroyed() && tab.guest.debugger.isAttached()) {
      return cached;
    }
    cached?.close();
    const session = await openDirectCdpSession(tab.guest, {
      onClose: () => {
        if (this.#sessions.get(tabRef) === session) this.#sessions.delete(tabRef);
        this.#forgetOutOfProcessRefs(tabRef);
      }
    });
    this.#sessions.set(tabRef, session);
    return session;
  }

  #forgetOutOfProcessRefs(tabRef: string): void {
    const refs = this.#refs.get(tabRef);
    if (refs === undefined) return;
    this.#refs.set(tabRef, inProcessRefs(refs));
  }

  cancel(tabRef: string): void {
    this.#active.get(tabRef)?.abort();
  }

  release(tabRef: string): void {
    this.cancel(tabRef);
    this.#sessions.get(tabRef)?.close();
    this.#sessions.delete(tabRef);
    this.#refs.delete(tabRef);
    this.#refReleases.set(tabRef, (this.#refReleases.get(tabRef) ?? 0) + 1);
  }

  async endSession(tabRef: string): Promise<void> {
    this.release(tabRef);
  }

  dispose(): void {
    for (const tabRef of new Set([
      ...this.#sessions.keys(),
      ...this.#active.keys(),
      ...this.#refs.keys()
    ])) {
      this.release(tabRef);
    }
  }
}
