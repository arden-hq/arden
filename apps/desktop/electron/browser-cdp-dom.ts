import fs from "node:fs/promises";
import { CDP_METHOD } from "./cdp-values.cjs";
import { fieldOf, isRecord } from "./unknown.cjs";

export interface CdpDebugger {
  attach(protocolVersion?: string): void;
  detach(): void;
  isAttached(): boolean;
  sendCommand(
    method: ExtraCdpMethod | (string & {}),
    params?: Record<string, unknown>,
    sessionId?: string
  ): Promise<unknown>;
  on(event: "detach", listener: () => void): void;
  off(event: "detach", listener: () => void): void;
}

export interface RefEntry {
  readonly ref: string;
  readonly backendNodeId: number;
  readonly role: string;
  readonly name: string;
}

export interface SnapshotResult {
  readonly snapshot: string;
  readonly refs: Record<string, { role: string; name: string }>;
  readonly refEntries: Map<string, RefEntry>;
}

export interface ElementBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface AxNode {
  readonly nodeId: string;
  readonly ignored: boolean;
  readonly role: string;
  readonly name: string;
  readonly value: string;
  readonly backendDOMNodeId: number | undefined;
  readonly childIds: readonly string[];
}

export const EXTRA_CDP = {
  getFullAXTree: "Accessibility.getFullAXTree",
  getDocument: "DOM.getDocument",
  querySelector: "DOM.querySelector",
  focus: "DOM.focus",
  setFileInputFiles: "DOM.setFileInputFiles",
  dispatchKeyEvent: "Input.dispatchKeyEvent"
} as const;
type ExtraCdpMethod = (typeof EXTRA_CDP)[keyof typeof EXTRA_CDP];

const SNAPSHOT_FLAG = {
  interactive: "-i",
  compact: "-c",
  depth: "-d",
  scope: "-s"
} as const;
type SnapshotFlag = (typeof SNAPSHOT_FLAG)[keyof typeof SNAPSHOT_FLAG];

const SCREENSHOT_FLAG = { annotate: "--annotate" } as const;
type ScreenshotFlag = (typeof SCREENSHOT_FLAG)[keyof typeof SCREENSHOT_FLAG];

const ROLE_VALUE_TYPE = {
  ignored: "ignored",
  none: "none",
  generic: "generic",
  rootWebArea: "RootWebArea",
  inlineTextBox: "InlineTextBox"
} as const;
type RoleValueType = (typeof ROLE_VALUE_TYPE)[keyof typeof ROLE_VALUE_TYPE];

const INTERACTIVE_ROLES: ReadonlySet<string> = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "listbox",
  "option",
  "checkbox",
  "radio",
  "switch",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "slider",
  "spinbutton",
  "treeitem"
]);

function isRoleType(value: string, expected: RoleValueType): boolean {
  return value === expected;
}

function isSnapshotFlag(value: string | undefined, expected: SnapshotFlag): boolean {
  return value === expected;
}

function hasScreenshotFlag(args: readonly string[], expected: ScreenshotFlag): boolean {
  return args.includes(expected);
}

function axString(value: unknown): string {
  const inner = fieldOf(value, "value");
  return typeof inner === "string" ? inner : "";
}

export function parseAxNodes(raw: unknown): AxNode[] {
  const list = fieldOf(raw, "nodes");
  if (!Array.isArray(list)) return [];
  const parsed: AxNode[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const nodeId = typeof item.nodeId === "string" ? item.nodeId : "";
    if (!nodeId) continue;
    const childIds = Array.isArray(item.childIds)
      ? item.childIds.filter((child): child is string => typeof child === "string")
      : [];
    const backendDOMNodeId =
      typeof item.backendDOMNodeId === "number" ? item.backendDOMNodeId : undefined;
    parsed.push({
      nodeId,
      ignored: item.ignored === true,
      role: axString(item.role),
      name: axString(item.name),
      value: axString(item.value),
      backendDOMNodeId,
      childIds
    });
  }
  return parsed;
}

function parseSnapshotArgs(args: readonly string[]): {
  interactive: boolean;
  compact: boolean;
  depth: number | undefined;
  scope: string | undefined;
} {
  let interactive = false;
  let compact = false;
  let depth: number | undefined;
  let scope: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (isSnapshotFlag(token, SNAPSHOT_FLAG.interactive)) interactive = true;
    else if (isSnapshotFlag(token, SNAPSHOT_FLAG.compact)) compact = true;
    else if (isSnapshotFlag(token, SNAPSHOT_FLAG.depth) && i + 1 < args.length) {
      const parsed = Number(args[i + 1]);
      if (Number.isInteger(parsed) && parsed >= 0) depth = parsed;
      i += 1;
    } else if (isSnapshotFlag(token, SNAPSHOT_FLAG.scope) && i + 1 < args.length) {
      scope = args[i + 1];
      i += 1;
    }
  }
  return { interactive, compact, depth, scope };
}

async function resolveScopeBackendNodeId(
  debuggerApi: CdpDebugger,
  scope: string
): Promise<number | undefined> {
  const doc = await debuggerApi.sendCommand(EXTRA_CDP.getDocument, { depth: 0 });
  const rootNodeId = fieldOf(fieldOf(doc, "root"), "nodeId");
  if (typeof rootNodeId !== "number") return undefined;
  const queried = await debuggerApi
    .sendCommand(EXTRA_CDP.querySelector, { nodeId: rootNodeId, selector: scope })
    .catch(() => undefined);
  const nodeId = fieldOf(queried, "nodeId");
  if (typeof nodeId !== "number" || nodeId === 0) return undefined;
  const described = await debuggerApi
    .sendCommand(CDP_METHOD.describeNode, { nodeId })
    .catch(() => undefined);
  const backend = fieldOf(fieldOf(described, "node"), "backendNodeId");
  return typeof backend === "number" ? backend : undefined;
}

export async function buildSnapshot(
  debuggerApi: CdpDebugger,
  args: readonly string[]
): Promise<SnapshotResult> {
  const { interactive, compact, depth, scope } = parseSnapshotArgs(args);
  const raw = await debuggerApi.sendCommand(
    EXTRA_CDP.getFullAXTree,
    depth !== undefined ? { depth: depth + 2 } : {}
  );
  const nodes = parseAxNodes(raw);
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  let root = nodes[0];
  if (scope !== undefined) {
    const scopeBackend = await resolveScopeBackendNodeId(debuggerApi, scope);
    if (scopeBackend === undefined) {
      return { snapshot: "", refs: {}, refEntries: new Map() };
    }
    const matched = nodes.find((node) => node.backendDOMNodeId === scopeBackend);
    if (matched) root = matched;
  }
  const lines: string[] = [];
  const refs: Record<string, { role: string; name: string }> = {};
  const refEntries = new Map<string, RefEntry>();
  let nextRef = 1;

  const visit = (node: AxNode | undefined, level: number): void => {
    if (!node) return;
    if (depth !== undefined && level > depth) return;
    const roleLower = node.role.toLowerCase();
    const isInteractive = INTERACTIVE_ROLES.has(roleLower);
    const skip =
      node.ignored ||
      isRoleType(roleLower, ROLE_VALUE_TYPE.ignored) ||
      isRoleType(roleLower, ROLE_VALUE_TYPE.none) ||
      isRoleType(node.role, ROLE_VALUE_TYPE.inlineTextBox) ||
      (compact && isRoleType(roleLower, ROLE_VALUE_TYPE.generic) && !node.name && !node.value);

    const include = interactive ? isInteractive && !node.ignored : !skip;
    let nextLevel = level;
    if (include) {
      let refTag = "";
      if (isInteractive && node.backendDOMNodeId !== undefined) {
        const key = `e${nextRef++}`;
        refs[key] = { role: roleLower, name: node.name };
        refEntries.set(`@${key}`, {
          ref: `@${key}`,
          backendNodeId: node.backendDOMNodeId,
          role: roleLower,
          name: node.name
        });
        refTag = ` [ref=${key}]`;
      }
      const indent = "  ".repeat(interactive ? 0 : Math.max(0, level));
      const label = node.name ? ` ${JSON.stringify(node.name)}` : "";
      const val =
        node.value && node.value !== node.name ? ` value=${JSON.stringify(node.value)}` : "";
      if (!isRoleType(node.role, ROLE_VALUE_TYPE.rootWebArea) || node.name.length > 0) {
        lines.push(`${indent}- ${node.role}${label}${val}${refTag}`);
        nextLevel = level + 1;
      }
    }
    for (const childId of node.childIds) visit(byId.get(childId), nextLevel);
  };

  visit(root, 0);
  return { snapshot: lines.join("\n"), refs, refEntries };
}

export async function resolveObjectId(
  debuggerApi: CdpDebugger,
  backendNodeId: number
): Promise<string> {
  const resolved = await debuggerApi.sendCommand(CDP_METHOD.resolveNode, { backendNodeId });
  const objectId = fieldOf(fieldOf(resolved, "object"), "objectId");
  if (typeof objectId !== "string") throw new Error("Element is no longer attached to the page");
  return objectId;
}

export async function resolveElementBox(
  debuggerApi: CdpDebugger,
  backendNodeId: number
): Promise<ElementBox | null> {
  const objectId = await resolveObjectId(debuggerApi, backendNodeId);
  const called = await debuggerApi.sendCommand(CDP_METHOD.callFunctionOn, {
    objectId,
    functionDeclaration: `function () {
      const r = this.getBoundingClientRect();
      return { x: r.left, y: r.top, width: r.width, height: r.height };
    }`,
    returnByValue: true
  });
  const value = fieldOf(fieldOf(called, "result"), "value");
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
  )
    return null;
  return { x, y, width, height };
}

export async function captureScreenshotToFile(
  debuggerApi: CdpDebugger,
  args: readonly string[],
  refEntries: ReadonlyMap<string, RefEntry>
): Promise<Record<string, unknown>> {
  const filePath = args[0];
  if (!filePath) throw new Error("Screenshot path is required");
  const annotated = hasScreenshotFlag(args, SCREENSHOT_FLAG.annotate);
  let overlayAdded = false;
  if (annotated && refEntries.size > 0) {
    const badges: Array<{ label: string; box: ElementBox }> = [];
    for (const [ref, entry] of refEntries) {
      if (badges.length >= 120) break;
      const box = await resolveElementBox(debuggerApi, entry.backendNodeId).catch(() => null);
      if (box) badges.push({ label: ref, box });
    }
    if (badges.length > 0) {
      await debuggerApi
        .sendCommand(CDP_METHOD.evaluate, {
          expression: `(() => {
            const root = document.createElement("div");
            root.id = "__arden-annotate-overlay";
            root.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;";
            for (const item of ${JSON.stringify(badges)}) {
              const tag = document.createElement("div");
              tag.textContent = item.label;
              tag.style.cssText = "position:fixed;font:bold 11px monospace;background:#111;color:#fff;padding:1px 3px;border-radius:2px;border:1px solid #f59e0b;";
              tag.style.left = Math.max(0, item.box.x) + "px";
              tag.style.top = Math.max(0, item.box.y) + "px";
              root.appendChild(tag);
            }
            document.documentElement.appendChild(root);
          })()`,
          returnByValue: true
        })
        .catch(() => undefined);
      overlayAdded = true;
    }
  }
  try {
    const reply = await debuggerApi.sendCommand(CDP_METHOD.captureScreenshot, { format: "png" });
    const base64 = fieldOf(reply, "data");
    if (typeof base64 !== "string" || base64.length === 0) {
      throw new Error("Screenshot capture returned no image");
    }
    await fs.writeFile(filePath, Buffer.from(base64, "base64"));
    return { path: filePath };
  } finally {
    if (overlayAdded) {
      await debuggerApi
        .sendCommand(CDP_METHOD.evaluate, {
          expression: 'document.getElementById("__arden-annotate-overlay")?.remove()',
          returnByValue: true
        })
        .catch(() => undefined);
    }
  }
}
