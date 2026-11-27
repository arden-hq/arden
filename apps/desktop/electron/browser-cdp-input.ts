import { CDP_METHOD, CDP_MOUSE_BUTTON, CDP_MOUSE_EVENT } from "./cdp-values.cjs";
import { fieldOf, isRecord } from "./unknown.cjs";
import { sleep } from "./vendor/std.cjs";
import { EXTRA_CDP, parseAxNodes, resolveObjectId, type CdpDebugger } from "./browser-cdp-dom.ts";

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

async function centerPoint(
  debuggerApi: CdpDebugger,
  backendNodeId: number
): Promise<{ x: number; y: number }> {
  const objectId = await resolveObjectId(debuggerApi, backendNodeId);
  const called = await debuggerApi.sendCommand(CDP_METHOD.callFunctionOn, {
    objectId,
    functionDeclaration: `function () {
      this.scrollIntoView({ block: "center", inline: "center" });
      const r = this.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }`,
    returnByValue: true
  });
  const value = fieldOf(fieldOf(called, "result"), "value");
  if (!isRecord(value) || typeof value.x !== "number" || typeof value.y !== "number") {
    throw new Error("Element has no visible bounding box");
  }
  return { x: value.x, y: value.y };
}

async function sendMouse(
  debuggerApi: CdpDebugger,
  type: (typeof CDP_MOUSE_EVENT)[keyof typeof CDP_MOUSE_EVENT],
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
  const button = options.button ?? CDP_MOUSE_BUTTON.none;
  const pointerTypes: Readonly<Record<string, AgentInputEvent["type"]>> = {
    [CDP_MOUSE_EVENT.mouseMoved]: "move",
    [CDP_MOUSE_EVENT.mousePressed]: "press",
    [CDP_MOUSE_EVENT.mouseReleased]: "release",
    [CDP_MOUSE_EVENT.mouseWheel]: "scroll"
  };
  const inputType = pointerTypes[type];
  if (inputType !== undefined) {
    try {
      options.onInput?.({ x: point.x, y: point.y, type: inputType, button });
    } catch {}
  }
  await debuggerApi.sendCommand(CDP_METHOD.dispatchMouseEvent, {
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
  await sendMouse(debuggerApi, CDP_MOUSE_EVENT.mouseMoved, point, viewScale, { onInput });
  for (let count = 1; count <= clicks; count += 1) {
    await sendMouse(debuggerApi, CDP_MOUSE_EVENT.mousePressed, point, viewScale, {
      button: CDP_MOUSE_BUTTON.left,
      buttons: 1,
      clickCount: count,
      onInput
    });
    await sendMouse(debuggerApi, CDP_MOUSE_EVENT.mouseReleased, point, viewScale, {
      button: CDP_MOUSE_BUTTON.left,
      buttons: 0,
      clickCount: count,
      onInput
    });
  }
}

export async function dispatchElementAction(
  debuggerApi: CdpDebugger,
  backendNodeId: number,
  action: ElementActionKind,
  values: readonly string[],
  options: { viewScale: number; onInput?: ((event: AgentInputEvent) => void) | undefined }
): Promise<Record<string, unknown>> {
  if (action === ACTION.upload) {
    await debuggerApi.sendCommand(EXTRA_CDP.setFileInputFiles, {
      backendNodeId,
      files: [...values]
    });
    return { uploaded: values.length };
  }
  if (action === ACTION.focus) {
    await debuggerApi.sendCommand(EXTRA_CDP.focus, { backendNodeId });
    return { focused: true };
  }
  if (action === ACTION.hover) {
    const point = await centerPoint(debuggerApi, backendNodeId);
    await sendMouse(debuggerApi, CDP_MOUSE_EVENT.mouseMoved, point, options.viewScale, {
      onInput: options.onInput
    });
    return { hovered: true };
  }
  if (action === ACTION.click || action === ACTION.dblclick) {
    const point = await centerPoint(debuggerApi, backendNodeId);
    await clickPoint(
      debuggerApi,
      point,
      options.viewScale,
      action === ACTION.dblclick ? 2 : 1,
      options.onInput
    );
    return { clicked: true };
  }
  if (action === ACTION.fill || action === ACTION.type) {
    const text = values[0] ?? "";
    const objectId = await resolveObjectId(debuggerApi, backendNodeId);
    await debuggerApi.sendCommand(EXTRA_CDP.focus, { backendNodeId }).catch(() => undefined);
    if (action === ACTION.fill) {
      await debuggerApi.sendCommand(CDP_METHOD.callFunctionOn, {
        objectId,
        functionDeclaration: `function () {
          if (typeof this.focus === "function") this.focus();
          if ("value" in this) {
            const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(this), "value");
            if (desc && typeof desc.set === "function") desc.set.call(this, "");
            else this.value = "";
            this.dispatchEvent(new Event("input", { bubbles: true }));
          } else if (this.isContentEditable) this.textContent = "";
        }`,
        returnByValue: true
      });
    }
    if (text.length > 0) await debuggerApi.sendCommand(CDP_METHOD.insertText, { text });
    return { filled: true };
  }
  if (action === ACTION.check || action === ACTION.uncheck) {
    const desired = action === ACTION.check;
    const objectId = await resolveObjectId(debuggerApi, backendNodeId);
    const state = await debuggerApi.sendCommand(CDP_METHOD.callFunctionOn, {
      objectId,
      functionDeclaration:
        'function () { return Boolean(this.checked || this.getAttribute("aria-checked") === "true"); }',
      returnByValue: true
    });
    if ((fieldOf(fieldOf(state, "result"), "value") === true) !== desired) {
      const point = await centerPoint(debuggerApi, backendNodeId);
      await clickPoint(debuggerApi, point, options.viewScale, 1, options.onInput);
    }
    return { checked: desired };
  }
  if (action === ACTION.select) {
    const objectId = await resolveObjectId(debuggerApi, backendNodeId);
    await debuggerApi.sendCommand(CDP_METHOD.callFunctionOn, {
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
  throw new Error(`Unsupported browser element action: ${String(action)}`);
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
  const metrics = await debuggerApi.sendCommand(CDP_METHOD.getLayoutMetrics).catch(() => undefined);
  const view = fieldOf(metrics, "cssVisualViewport");
  const width =
    typeof fieldOf(view, "clientWidth") === "number" ? Number(fieldOf(view, "clientWidth")) : 800;
  const height =
    typeof fieldOf(view, "clientHeight") === "number" ? Number(fieldOf(view, "clientHeight")) : 600;
  await sendMouse(
    debuggerApi,
    CDP_MOUSE_EVENT.mouseWheel,
    { x: width / 2, y: height / 2 },
    viewScale,
    { deltaX, deltaY, onInput }
  );
  return { scrolled: direction, amount };
}

export async function findAndAct(
  debuggerApi: CdpDebugger,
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

  let backendNodeId: number | undefined;
  if (isToken(kind, TOKENS.role)) {
    const nodes = parseAxNodes(await debuggerApi.sendCommand(EXTRA_CDP.getFullAXTree));
    const wantedRole = targetValue.toLowerCase();
    const matches = nodes.filter((node) => {
      if (node.ignored || node.backendDOMNodeId === undefined) return false;
      if (node.role.toLowerCase() !== wantedRole) return false;
      if (roleName === undefined) return true;
      return exact
        ? node.name === roleName
        : node.name.toLowerCase().includes(roleName.toLowerCase());
    });
    if (matches.length === 0)
      return { success: false, error: `No element found with role ${targetValue}` };
    if (matches.length > 1) {
      return {
        success: false,
        error: `${matches.length} elements have role ${targetValue}; use a snapshot node ref`
      };
    }
    backendNodeId = matches[0]?.backendDOMNodeId;
  } else {
    const found = await debuggerApi.sendCommand(CDP_METHOD.evaluate, {
      expression: `(() => {
        const kind = ${JSON.stringify(kind)};
        const value = ${JSON.stringify(targetValue)};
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
        return hits.length === 1 ? hits[0] : null;
      })()`,
      returnByValue: false
    });
    const objectId = fieldOf(fieldOf(found, "result"), "objectId");
    if (typeof objectId !== "string") {
      return {
        success: false,
        error: `No element found matching ${kind} ${JSON.stringify(targetValue)}`
      };
    }
    const described = await debuggerApi.sendCommand(CDP_METHOD.describeNode, { objectId });
    const node = fieldOf(fieldOf(described, "node"), "backendNodeId");
    if (typeof node !== "number") {
      return {
        success: false,
        error: `No element found matching ${kind} ${JSON.stringify(targetValue)}`
      };
    }
    backendNodeId = node;
  }

  const actionMap: Readonly<Record<string, ElementActionKind>> = ACTION;
  const resolvedAction = actionMap[action];
  if (backendNodeId === undefined) return { success: false, error: "No element found" };
  if (resolvedAction === undefined)
    return { success: false, error: `Unsupported find action: ${action}` };
  return {
    success: true,
    data: await dispatchElementAction(debuggerApi, backendNodeId, resolvedAction, values, options)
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
      const ready = await debuggerApi.sendCommand(CDP_METHOD.evaluate, {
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
      const found = await debuggerApi.sendCommand(CDP_METHOD.evaluate, {
        expression: `(document.body?.innerText || "").includes(${JSON.stringify(value)})`,
        returnByValue: true
      });
      if (fieldOf(fieldOf(found, "result"), "value") === true) return { text: value };
    } else {
      const found = await debuggerApi.sendCommand(CDP_METHOD.evaluate, {
        expression: `Boolean(document.querySelector(${JSON.stringify(value)}))`,
        returnByValue: true
      });
      if (fieldOf(fieldOf(found, "result"), "value") === true) return { selector: value };
    }
    await sleep(100, signal);
  }
  throw new Error(`Timed out waiting for ${flag ?? "element"} ${value}`);
}
