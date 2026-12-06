import { fieldOf, isRecord } from "./unknown.cjs";
import { sleep } from "./vendor/std.cjs";
import {
  CdpDomainError,
  elementTarget,
  evaluateInFrame,
  EXTRA_CDP,
  framesOf,
  loadFrames,
  resolveElementBox,
  resolveObjectId,
  scopedDebugger,
  tolerate,
  type CdpDebugger,
  type ElementBox,
  type ElementTarget,
  type FrameNode,
  type FrameSessions
} from "./browser-cdp-dom.ts";

export interface AgentInputEvent {
  readonly x: number;
  readonly y: number;
  readonly type: "move" | "press" | "release" | "scroll";
  readonly button: string;
}

const ACTION = {
  click: "click",
  dblclick: "dblclick",
  hover: "hover",
  focus: "focus",
  fill: "fill",
  type: "type",
  check: "check",
  uncheck: "uncheck",
  select: "select",
  upload: "upload"
} as const;
export type ElementActionKind = (typeof ACTION)[keyof typeof ACTION];

const TOKENS = {
  role: "role",
  name: "--name",
  exact: "--exact",
  up: "up",
  down: "down",
  left: "left",
  right: "right",
  text: "--text",
  url: "--url",
  load: "--load",
  timeout: "--timeout",
  domcontentloaded: "domcontentloaded",
  loadState: "load",
  networkidle: "networkidle",
  keyDown: "keyDown",
  rawKeyDown: "rawKeyDown",
  keyUp: "keyUp",
  alt: "alt",
  control: "control",
  ctrl: "ctrl",
  meta: "meta",
  command: "command",
  cmd: "cmd",
  shift: "shift",
  complete: "complete",
  interactive: "interactive"
} as const;
type CdpInputToken = (typeof TOKENS)[keyof typeof TOKENS];

const SPECIAL_KEYS: Readonly<Record<string, { code: string; keyCode: number; text?: string }>> = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" },
  Tab: { code: "Tab", keyCode: 9 },
  Escape: { code: "Escape", keyCode: 27 },
  Backspace: { code: "Backspace", keyCode: 8 },
  Delete: { code: "Delete", keyCode: 46 },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  Home: { code: "Home", keyCode: 36 },
  End: { code: "End", keyCode: 35 },
  PageUp: { code: "PageUp", keyCode: 33 },
  PageDown: { code: "PageDown", keyCode: 34 },
  Space: { code: "Space", keyCode: 32, text: " " },
  " ": { code: "Space", keyCode: 32, text: " " }
};

function isToken(value: unknown, expected: CdpInputToken): boolean {
  return value === expected;
}

function parseElementRect(value: unknown): ElementBox | null {
  if (!isRecord(value)) return null;
  const { x, y, width, height } = value;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  return { x, y, width, height };
}

async function centerPoint(target: ElementTarget): Promise<{ x: number; y: number }> {
  const box = await resolveElementBox(target, { scroll: true });
  if (!box) throw new CdpDomainError("Element has no visible bounding box");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function sendMouse(
  debuggerApi: CdpDebugger,
  type: "mouseMoved" | "mousePressed" | "mouseReleased" | "mouseWheel",
  point: { x: number; y: number },
  viewScale: number,
  options: {
    button?: string | undefined;
    buttons?: number | undefined;
    clickCount?: number | undefined;
    deltaX?: number | undefined;
    deltaY?: number | undefined;
    onInput?: ((event: AgentInputEvent) => void) | undefined;
  } = {}
): Promise<void> {
  const button = options.button ?? "none";
  const pointerTypes: Readonly<Record<string, AgentInputEvent["type"]>> = {
    ["mouseMoved"]: "move",
    ["mousePressed"]: "press",
    ["mouseReleased"]: "release",
    ["mouseWheel"]: "scroll"
  };
  const inputType = pointerTypes[type];
  if (inputType !== undefined) {
    try {
      options.onInput?.({ x: point.x, y: point.y, type: inputType, button });
    } catch {}
  }
  await debuggerApi.sendCommand("Input.dispatchMouseEvent", {
    type,
    x: point.x * viewScale,
    y: point.y * viewScale,
    button,
    buttons: options.buttons ?? 0,
    clickCount: options.clickCount ?? 0,
    ...(options.deltaX !== undefined ? { deltaX: options.deltaX } : {}),
    ...(options.deltaY !== undefined ? { deltaY: options.deltaY } : {})
  });
}

async function clickPoint(
  debuggerApi: CdpDebugger,
  point: { x: number; y: number },
  viewScale: number,
  clicks: number,
  onInput: ((event: AgentInputEvent) => void) | undefined
): Promise<void> {
  await sendMouse(debuggerApi, "mouseMoved", point, viewScale, { onInput });
  for (let count = 1; count <= clicks; count += 1) {
    await sendMouse(debuggerApi, "mousePressed", point, viewScale, {
      button: "left",
      buttons: 1,
      clickCount: count,
      onInput
    });
    await sendMouse(debuggerApi, "mouseReleased", point, viewScale, {
      button: "left",
      buttons: 0,
      clickCount: count,
      onInput
    });
  }
}

export async function dispatchElementAction(
  target: ElementTarget,
  action: ElementActionKind,
  values: readonly string[],
  options: { viewScale: number; onInput?: ((event: AgentInputEvent) => void) | undefined }
): Promise<Record<string, unknown>> {
  const { dom, input, backendNodeId } = target;
  if (action === ACTION.upload) {
    await dom.sendCommand(EXTRA_CDP.setFileInputFiles, {
      backendNodeId,
      files: [...values]
    });
    return { uploaded: values.length };
  }
  if (action === ACTION.focus) {
    await dom.sendCommand(EXTRA_CDP.focus, { backendNodeId });
    return { focused: true, backendNodeId, topFrame: target.owners.length === 0 };
  }
  if (action === ACTION.hover) {
    const point = await centerPoint(target);
    await sendMouse(input, "mouseMoved", point, options.viewScale, {
      onInput: options.onInput
    });
    return { hovered: true };
  }
  if (action === ACTION.click || action === ACTION.dblclick) {
    const point = await centerPoint(target);
    await clickPoint(
      input,
      point,
      options.viewScale,
      action === ACTION.dblclick ? 2 : 1,
      options.onInput
    );
    return { clicked: true };
  }
  if (action === ACTION.fill || action === ACTION.type) {
    const text = values[0] ?? "";
    const objectId = await resolveObjectId(dom, backendNodeId);
    await dom.sendCommand(EXTRA_CDP.focus, { backendNodeId }).catch(tolerate(undefined));
    const focusReply = await dom.sendCommand("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: `function (clear) {
        if (!this.isConnected) return { status: "detached" };
        if (typeof this.scrollIntoView === "function") {
          this.scrollIntoView({ block: "center", inline: "center" });
        }
        if (typeof this.focus === "function") this.focus({ preventScroll: false });
        if (!this.isConnected) return { status: "detached" };
        const doc = this.ownerDocument || document;
        const root = typeof this.getRootNode === "function" ? this.getRootNode() : null;
        const isFocused = () => doc.activeElement === this || root?.activeElement === this;
        if (!isFocused()) return { status: "unfocused" };
        if (clear) {
          let cleared = false;
          if ("value" in this) {
            const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(this), "value");
            if (desc && typeof desc.set === "function") desc.set.call(this, "");
            else this.value = "";
            this.dispatchEvent(new Event("input", { bubbles: true }));
            cleared = true;
          } else if (this.isContentEditable) {
            this.textContent = "";
            cleared = true;
          }
          if (!this.isConnected) return { status: cleared ? "detached_after_clear" : "detached" };
          if (!isFocused()) return { status: cleared ? "unfocused_after_clear" : "unfocused" };
        }
        const r =
          typeof this.getBoundingClientRect === "function" ? this.getBoundingClientRect() : null;
        return {
          status: "focused",
          rect: r ? { x: r.left, y: r.top, width: r.width, height: r.height } : null
        };
      }`,
      arguments: [{ value: action === ACTION.fill }],
      returnByValue: true
    });
    if (fieldOf(focusReply, "exceptionDetails") !== undefined) {
      throw new Error("Target script threw while focusing or clearing field");
    }
    const rawFocus = fieldOf(fieldOf(focusReply, "result"), "value");
    const status = typeof rawFocus === "string" ? rawFocus : fieldOf(rawFocus, "status");
    if (status === "detached_after_clear") {
      throw new Error("Target detached after clearing value");
    }
    if (status === "unfocused_after_clear") {
      throw new Error("Target lost focus after clearing value");
    }
    if (status === "detached") {
      throw new CdpDomainError("Element is no longer attached to the page");
    }
    if (status !== "focused") {
      throw new CdpDomainError("Element could not be focused");
    }
    const box = target.owners.length === 0 ? parseElementRect(fieldOf(rawFocus, "rect")) : null;
    if (box !== null) {
      try {
        options.onInput?.({
          x: box.x + box.width / 2,
          y: box.y + box.height / 2,
          type: "move",
          button: "none"
        });
      } catch {}
    }
    if (text.length > 0) await input.sendCommand("Input.insertText", { text });
    return { filled: true };
  }
  if (action === ACTION.check || action === ACTION.uncheck) {
    const desired = action === ACTION.check;
    const objectId = await resolveObjectId(dom, backendNodeId);
    const state = await dom.sendCommand("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration:
        'function () { return Boolean(this.checked || this.getAttribute("aria-checked") === "true"); }',
      returnByValue: true
    });
    if ((fieldOf(fieldOf(state, "result"), "value") === true) !== desired) {
      const point = await centerPoint(target);
      await clickPoint(input, point, options.viewScale, 1, options.onInput);
    }
    return { checked: desired };
  }
  if (action === ACTION.select) {
    const objectId = await resolveObjectId(dom, backendNodeId);
    await dom.sendCommand("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: `function (wanted) {
        const set = new Set(wanted);
        for (const opt of Array.from(this.options || [])) {
          opt.selected = set.has(opt.value) || set.has(opt.label) || set.has((opt.textContent || "").trim());
        }
        this.dispatchEvent(new Event("input", { bubbles: true }));
        this.dispatchEvent(new Event("change", { bubbles: true }));
      }`,
      arguments: [{ value: [...values] }],
      returnByValue: true
    });
    return { selected: [...values] };
  }
  throw new CdpDomainError(`Unsupported browser element action: ${String(action)}`);
}

export async function dispatchKeyPress(
  debuggerApi: CdpDebugger,
  combo: string
): Promise<Record<string, unknown>> {
  const parts = combo.split("+").filter((part) => part.length > 0);
  const key = parts.at(-1) ?? combo;
  let modifiers = 0;
  for (const mod of parts.slice(0, -1)) {
    const lower = mod.toLowerCase();
    if (isToken(lower, TOKENS.alt)) modifiers |= 1;
    else if (isToken(lower, TOKENS.control) || isToken(lower, TOKENS.ctrl)) modifiers |= 2;
    else if (
      isToken(lower, TOKENS.meta) ||
      isToken(lower, TOKENS.command) ||
      isToken(lower, TOKENS.cmd)
    )
      modifiers |= 4;
    else if (isToken(lower, TOKENS.shift)) modifiers |= 8;
  }
  const special = SPECIAL_KEYS[key];
  const text = special?.text ?? (key.length === 1 && modifiers === 0 ? key : undefined);
  const code = special?.code ?? (key.length === 1 ? `Key${key.toUpperCase()}` : key);
  const keyCode = special?.keyCode ?? (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0);
  await debuggerApi.sendCommand(EXTRA_CDP.dispatchKeyEvent, {
    type: text !== undefined ? TOKENS.keyDown : TOKENS.rawKeyDown,
    key,
    code,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
    modifiers,
    ...(text !== undefined ? { text, unmodifiedText: text } : {})
  });
  await debuggerApi.sendCommand(EXTRA_CDP.dispatchKeyEvent, {
    type: TOKENS.keyUp,
    key,
    code,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
    modifiers
  });
  return { pressed: combo };
}

export async function dispatchScroll(
  debuggerApi: CdpDebugger,
  args: readonly string[],
  viewScale: number,
  onInput?: (event: AgentInputEvent) => void
): Promise<Record<string, unknown>> {
  const direction = args[0] ?? TOKENS.down;
  const amount = Math.max(1, Number(args[1] ?? 500) || 500);
  const deltaByDirection: Readonly<Record<string, readonly [number, number]>> = {
    [TOKENS.left]: [-amount, 0],
    [TOKENS.right]: [amount, 0],
    [TOKENS.up]: [0, -amount],
    [TOKENS.down]: [0, amount]
  };
  const [deltaX, deltaY] = deltaByDirection[direction] ?? [0, 0];
  const metrics = await debuggerApi.sendCommand("Page.getLayoutMetrics").catch(tolerate(undefined));
  const view = fieldOf(metrics, "cssVisualViewport");
  const width =
    typeof fieldOf(view, "clientWidth") === "number" ? Number(fieldOf(view, "clientWidth")) : 800;
  const height =
    typeof fieldOf(view, "clientHeight") === "number" ? Number(fieldOf(view, "clientHeight")) : 600;
  await sendMouse(debuggerApi, "mouseWheel", { x: width / 2, y: height / 2 }, viewScale, {
    deltaX,
    deltaY,
    onInput
  });
  return { scrolled: direction, amount };
}

function findExpression(kind: string, value: string, exact: boolean): string {
  return `(() => {
        const kind = ${JSON.stringify(kind)};
        const value = ${JSON.stringify(value)};
        const exact = ${JSON.stringify(exact)};
        const match = (s) => { const t = String(s || "").trim(); return exact ? t === value : t.toLowerCase().includes(value.toLowerCase()); };
        const hits = Array.from(document.querySelectorAll("*")).filter((el) => {
          if (kind === "testid") return match(el.getAttribute("data-testid"));
          if (kind === "placeholder") return match(el.getAttribute("placeholder"));
          if (kind === "alt") return match(el.getAttribute("alt"));
          if (kind === "title") return match(el.getAttribute("title"));
          if (kind === "label") return match(el.getAttribute("aria-label")) || Boolean(el.labels && Array.from(el.labels).some((l) => match(l.textContent)));
          if (kind === "text") return match((el.childElementCount === 0 ? el.textContent : "") || el.getAttribute("aria-label"));
          return false;
        });
        return hits.length > 1 ? "many" : hits[0] ?? null;
      })()`;
}

export async function findAndAct(
  debuggerApi: CdpDebugger,
  sessions: FrameSessions,
  args: readonly string[],
  options: { viewScale: number; onInput?: ((event: AgentInputEvent) => void) | undefined }
): Promise<{ success: true; data: Record<string, unknown> } | { success: false; error: string }> {
  const kind = args[0] ?? "";
  const targetValue = args[1] ?? "";
  const action = args[2] ?? ACTION.click;
  const values: string[] = [];
  let roleName: string | undefined;
  let exact = false;
  for (let i = 3; i < args.length; i += 1) {
    const token = args[i];
    if (token === undefined) continue;
    if (isToken(token, TOKENS.name) && i + 1 < args.length) {
      roleName = args[i + 1];
      i += 1;
    } else if (isToken(token, TOKENS.exact)) {
      exact = true;
    } else {
      values.push(token);
    }
  }

  const actionMap: Readonly<Record<string, ElementActionKind>> = ACTION;
  const resolvedAction = actionMap[action];
  if (resolvedAction === undefined)
    return { success: false, error: `Unsupported find action: ${action}` };

  const frames = framesOf((await loadFrames(debuggerApi, sessions)).top);
  const found: FrameNode[] = [];
  if (isToken(kind, TOKENS.role)) {
    const wantedRole = targetValue.toLowerCase();
    const collect = (normalize: (name: string) => string): FrameNode[] => {
      const hits: FrameNode[] = [];
      const wantedName = roleName === undefined ? undefined : normalize(roleName);
      for (const frame of frames) {
        for (const node of frame.nodes) {
          if (node.ignored || node.backendDOMNodeId === undefined) continue;
          if (node.role.toLowerCase() !== wantedRole) continue;
          if (wantedName !== undefined) {
            const candidate = normalize(node.name);
            if (
              exact
                ? candidate !== wantedName
                : !candidate.toLowerCase().includes(wantedName.toLowerCase())
            )
              continue;
          }
          hits.push({
            backendNodeId: node.backendDOMNodeId,
            sessionId: frame.sessionId,
            owners: frame.owners
          });
        }
      }
      return hits;
    };
    const direct = collect((name) => name);
    const hits =
      direct.length === 0 && roleName !== undefined
        ? collect((name) => name.replace(/\s+/gu, ""))
        : direct;
    found.push(...hits);
    if (found.length === 0)
      return { success: false, error: `No element found with role ${targetValue}` };
    if (found.length > 1) {
      return {
        success: false,
        error: `${found.length} elements have role ${targetValue}; use a snapshot node ref`
      };
    }
  } else {
    const expression = findExpression(kind, targetValue, exact);
    let ambiguous = false;
    for (const frame of frames) {
      const reply = await evaluateInFrame(debuggerApi, frame, expression).catch(
        tolerate(undefined)
      );
      const result = fieldOf(reply, "result");
      if (fieldOf(result, "value") === "many") ambiguous = true;
      const objectId = fieldOf(result, "objectId");
      if (typeof objectId !== "string") continue;
      const described = await scopedDebugger(debuggerApi, frame.sessionId).sendCommand(
        EXTRA_CDP.describeNode,
        { objectId }
      );
      const backendNodeId = fieldOf(fieldOf(described, "node"), "backendNodeId");
      if (typeof backendNodeId === "number")
        found.push({ backendNodeId, sessionId: frame.sessionId, owners: frame.owners });
    }
    if (ambiguous || found.length !== 1) {
      return {
        success: false,
        error: `No element found matching ${kind} ${JSON.stringify(targetValue)}`
      };
    }
  }
  const [node] = found;
  if (node === undefined) return { success: false, error: "No element found" };
  return {
    success: true,
    data: await dispatchElementAction(
      elementTarget(debuggerApi, node),
      resolvedAction,
      values,
      options
    )
  };
}

function globMatches(pattern: string, text: string): boolean {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, ".*")
    .replace(/\*/g, "[^/]*");
  return new RegExp(escaped).test(text);
}

export async function waitForCondition(
  debuggerApi: CdpDebugger,
  getUrl: () => string,
  args: readonly string[],
  signal: AbortSignal
): Promise<Record<string, unknown>> {
  let flag: string | undefined;
  let value = "";
  let timeoutMs = 30_000;
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === undefined) continue;
    if (isToken(token, TOKENS.timeout) && i + 1 < args.length) {
      const parsed = Number(args[i + 1]);
      if (Number.isFinite(parsed) && parsed > 0) timeoutMs = parsed;
      i += 1;
    } else if (
      (isToken(token, TOKENS.text) || isToken(token, TOKENS.url) || isToken(token, TOKENS.load)) &&
      i + 1 < args.length
    ) {
      flag = token;
      value = args[i + 1] ?? "";
      i += 1;
    } else if (!value) {
      value = token;
    }
  }
  if (flag === undefined && /^\d+$/.test(value)) {
    const ms = Math.min(Number(value), timeoutMs);
    await sleep(ms, signal);
    return { waitedMs: ms };
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    if (isToken(flag, TOKENS.url)) {
      if (globMatches(value, getUrl())) return { url: getUrl() };
    } else if (isToken(flag, TOKENS.load)) {
      const ready = await debuggerApi.sendCommand("Runtime.evaluate", {
        expression: "document.readyState",
        returnByValue: true
      });
      const state = fieldOf(fieldOf(ready, "result"), "value");
      if (
        (isToken(value, TOKENS.domcontentloaded) &&
          (isToken(state, TOKENS.interactive) || isToken(state, TOKENS.complete))) ||
        ((isToken(value, TOKENS.loadState) || isToken(value, TOKENS.networkidle)) &&
          isToken(state, TOKENS.complete))
      )
        return { load: value };
    } else if (isToken(flag, TOKENS.text)) {
      const found = await debuggerApi.sendCommand("Runtime.evaluate", {
        expression: `(document.body?.innerText || "").includes(${JSON.stringify(value)})`,
        returnByValue: true
      });
      if (fieldOf(fieldOf(found, "result"), "value") === true) return { text: value };
    } else {
      const found = await debuggerApi.sendCommand("Runtime.evaluate", {
        expression: `Boolean(document.querySelector(${JSON.stringify(value)}))`,
        returnByValue: true
      });
      if (fieldOf(fieldOf(found, "result"), "value") === true) return { selector: value };
    }
    await sleep(100, signal);
  }
  throw new CdpDomainError(`Timed out waiting for ${flag ?? "element"} ${value}`);
}
