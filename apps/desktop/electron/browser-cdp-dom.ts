import fs from "node:fs/promises";
import { errorText, fieldOf, isRecord } from "./unknown.cjs";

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

export class CdpAbortError extends Error {
  override readonly name = "CdpAbortError";
}

export class CdpDomainError extends Error {
  override readonly name = "CdpDomainError";
}

export function tolerate<T>(fallback: T): (error: unknown) => T {
  return (error) => {
    if (error instanceof CdpAbortError) throw error;
    return fallback;
  };
}

interface FrameOwner {
  readonly sessionId: string | undefined;
  readonly backendNodeId: number;
}

export interface FrameNode {
  readonly backendNodeId: number;
  readonly sessionId: string | undefined;
  readonly owners: readonly FrameOwner[];
}

export interface RefEntry extends FrameNode {
  readonly ref: string;
  readonly role: string;
  readonly name: string;
}

export type FrameSessions = Map<string, string>;

export function inProcessRefs(refs: ReadonlyMap<string, RefEntry>): Map<string, RefEntry> {
  return new Map(
    [...refs].filter(
      ([, entry]) =>
        entry.sessionId === undefined &&
        entry.owners.every((owner) => owner.sessionId === undefined)
    )
  );
}

export interface ElementTarget {
  readonly input: CdpDebugger;
  readonly dom: CdpDebugger;
  readonly sessionId?: string | undefined;
  readonly backendNodeId: number;
  readonly owners: ReadonlyArray<{
    readonly dom: CdpDebugger;
    readonly sessionId?: string | undefined;
    readonly backendNodeId: number;
  }>;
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

interface AxNode {
  readonly nodeId: string;
  readonly ignored: boolean;
  readonly role: string;
  readonly name: string;
  readonly value: string;
  readonly states: readonly string[];
  readonly backendDOMNodeId: number | undefined;
  readonly childIds: readonly string[];
}

export const EXTRA_CDP = {
  getFullAXTree: "Accessibility.getFullAXTree",
  describeNode: "DOM.describeNode",
  getTargets: "Target.getTargets",
  attachToTarget: "Target.attachToTarget",
  createIsolatedWorld: "Page.createIsolatedWorld",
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

type RoleValueType = "ignored" | "none" | "generic" | "RootWebArea" | "InlineTextBox";

const FRAME_ROLES: ReadonlySet<string> = new Set(["Iframe", "IframePresentational"]);
const MAX_FRAME_DEPTH = 8;
const MAX_FRAME_ATTEMPTS = 32;
const FIND_WORLD = "arden-find";

type FrameWorld = { readonly kind: "main" } | { readonly kind: "child"; readonly frameId: string };

export interface FrameDocument {
  readonly sessionId: string | undefined;
  readonly world: FrameWorld;
  readonly owners: readonly FrameOwner[];
  readonly nodes: readonly AxNode[];
  readonly byId: ReadonlyMap<string, AxNode>;
  readonly children: ReadonlyMap<string, FrameDocument>;
}

interface FrameCoverage {
  attempts: number;
  beyondDepth: number;
  beyondBudget: number;
  repeated: number;
  inaccessible: number;
  readonly visited: Set<string>;
}

export function scopedDebugger(root: CdpDebugger, sessionId: string | undefined): CdpDebugger {
  if (sessionId === undefined) return root;
  return {
    attach: (protocolVersion) => root.attach(protocolVersion),
    detach: () => root.detach(),
    isAttached: () => root.isAttached(),
    on: (event, listener) => root.on(event, listener),
    off: (event, listener) => root.off(event, listener),
    sendCommand: (method, params) => root.sendCommand(method, params, sessionId)
  };
}

export function elementTarget(root: CdpDebugger, node: FrameNode): ElementTarget {
  return {
    input: root,
    dom: scopedDebugger(root, node.sessionId),
    sessionId: node.sessionId,
    backendNodeId: node.backendNodeId,
    owners: node.owners.map((owner) => ({
      dom: scopedDebugger(root, owner.sessionId),
      sessionId: owner.sessionId,
      backendNodeId: owner.backendNodeId
    }))
  };
}

async function outOfProcessFrames(root: CdpDebugger): Promise<ReadonlySet<string>> {
  const reply = await root.sendCommand(EXTRA_CDP.getTargets).catch(tolerate(undefined));
  const infos = fieldOf(reply, "targetInfos");
  if (!Array.isArray(infos)) return new Set();
  const ids = new Set<string>();
  for (const info of infos) {
    const type = fieldOf(info, "type");
    const targetId = fieldOf(info, "targetId");
    if (type === "iframe" && typeof targetId === "string") ids.add(targetId);
  }
  return ids;
}

async function attachFrameSession(
  root: CdpDebugger,
  sessions: FrameSessions,
  frameId: string
): Promise<string> {
  const reply = await root.sendCommand(EXTRA_CDP.attachToTarget, {
    targetId: frameId,
    flatten: true
  });
  const sessionId = fieldOf(reply, "sessionId");
  if (typeof sessionId !== "string") throw new Error("Frame session is unavailable");
  sessions.set(frameId, sessionId);
  return sessionId;
}

async function childFrameId(
  debuggerApi: CdpDebugger,
  backendNodeId: number
): Promise<string | undefined> {
  const described = await debuggerApi.sendCommand(EXTRA_CDP.describeNode, { backendNodeId });
  const node = fieldOf(described, "node");
  const frameId = fieldOf(node, "frameId") ?? fieldOf(fieldOf(node, "contentDocument"), "frameId");
  return typeof frameId === "string" ? frameId : undefined;
}

async function loadRemoteFrameDocument(
  root: CdpDebugger,
  sessions: FrameSessions,
  getRemote: () => Promise<ReadonlySet<string>>,
  frameId: string,
  owners: readonly FrameOwner[],
  frameDepth: number,
  coverage: FrameCoverage
): Promise<FrameDocument> {
  const cached = sessions.get(frameId);
  if (cached !== undefined) {
    try {
      return await loadFrameDocument(
        root,
        sessions,
        getRemote,
        { sessionId: cached, world: { kind: "main" }, owners },
        {},
        frameDepth,
        coverage
      );
    } catch (error) {
      if (error instanceof CdpAbortError) throw error;
      if (sessions.get(frameId) === cached) sessions.delete(frameId);
    }
  }
  const sessionId = await attachFrameSession(root, sessions, frameId);
  return loadFrameDocument(
    root,
    sessions,
    getRemote,
    { sessionId, world: { kind: "main" }, owners },
    {},
    frameDepth,
    coverage
  );
}

async function loadFrameDocument(
  root: CdpDebugger,
  sessions: FrameSessions,
  getRemote: () => Promise<ReadonlySet<string>>,
  place: { sessionId: string | undefined; world: FrameWorld; owners: readonly FrameOwner[] },
  params: Record<string, unknown>,
  frameDepth: number,
  coverage: FrameCoverage
): Promise<FrameDocument> {
  const session = scopedDebugger(root, place.sessionId);
  const nodes = parseAxNodes(await session.sendCommand(EXTRA_CDP.getFullAXTree, params));
  const children = new Map<string, FrameDocument>();
  const eligible: Array<{
    readonly node: AxNode;
    readonly backendNodeId: number;
    readonly owners: readonly FrameOwner[];
  }> = [];
  for (const node of nodes) {
    if (node.ignored || !FRAME_ROLES.has(node.role) || node.backendDOMNodeId === undefined)
      continue;
    if (frameDepth + 1 > MAX_FRAME_DEPTH) {
      coverage.beyondDepth += 1;
      continue;
    }
    if (coverage.attempts >= MAX_FRAME_ATTEMPTS) {
      coverage.beyondBudget += 1;
      continue;
    }
    coverage.attempts += 1;
    eligible.push({
      node,
      backendNodeId: node.backendDOMNodeId,
      owners: [
        ...place.owners,
        { sessionId: place.sessionId, backendNodeId: node.backendDOMNodeId }
      ]
    });
  }
  if (eligible.length > 0) {
    const [remote, describedIds] = await Promise.all([
      getRemote(),
      Promise.all(
        eligible.map((item) => childFrameId(session, item.backendNodeId).catch(tolerate(undefined)))
      )
    ]);
    const targets: Array<{
      readonly nodeId: string;
      readonly frameId: string;
      readonly owners: readonly FrameOwner[];
    }> = [];
    for (let i = 0; i < eligible.length; i += 1) {
      const item = eligible[i];
      const frameId = describedIds[i];
      if (!item) continue;
      if (frameId === undefined) {
        coverage.inaccessible += 1;
        continue;
      }
      if (coverage.visited.has(frameId)) {
        coverage.repeated += 1;
        continue;
      }
      coverage.visited.add(frameId);
      targets.push({ nodeId: item.node.nodeId, frameId, owners: item.owners });
    }
    const loaded = await Promise.all(
      targets.map(async (target) => {
        try {
          const doc = remote.has(target.frameId)
            ? await loadRemoteFrameDocument(
                root,
                sessions,
                getRemote,
                target.frameId,
                target.owners,
                frameDepth + 1,
                coverage
              )
            : await loadFrameDocument(
                root,
                sessions,
                getRemote,
                {
                  sessionId: place.sessionId,
                  world: { kind: "child", frameId: target.frameId },
                  owners: target.owners
                },
                { frameId: target.frameId },
                frameDepth + 1,
                coverage
              );
          return { nodeId: target.nodeId, doc };
        } catch (error) {
          if (error instanceof CdpAbortError) throw error;
          coverage.inaccessible += 1;
          return undefined;
        }
      })
    );
    for (const entry of loaded) {
      if (entry !== undefined) children.set(entry.nodeId, entry.doc);
    }
  }
  return {
    sessionId: place.sessionId,
    world: place.world,
    owners: place.owners,
    nodes,
    byId: new Map(nodes.map((node) => [node.nodeId, node])),
    children
  };
}

export async function loadFrames(
  root: CdpDebugger,
  sessions: FrameSessions,
  rootParams: Record<string, unknown> = {}
): Promise<{ readonly top: FrameDocument; readonly coverage: string | undefined }> {
  const coverage: FrameCoverage = {
    attempts: 0,
    beyondDepth: 0,
    beyondBudget: 0,
    repeated: 0,
    inaccessible: 0,
    visited: new Set()
  };
  let remotePromise: Promise<ReadonlySet<string>> | undefined;
  const getRemote = (): Promise<ReadonlySet<string>> => {
    if (remotePromise === undefined) remotePromise = outOfProcessFrames(root);
    return remotePromise;
  };
  const top = await loadFrameDocument(
    root,
    sessions,
    getRemote,
    { sessionId: undefined, world: { kind: "main" }, owners: [] },
    rootParams,
    0,
    coverage
  );
  const missing =
    coverage.beyondDepth + coverage.beyondBudget + coverage.repeated + coverage.inaccessible;
  return {
    top,
    coverage:
      missing === 0
        ? undefined
        : `[Frame coverage incomplete: ${coverage.beyondDepth} beyond depth ${MAX_FRAME_DEPTH}, ${coverage.beyondBudget} beyond frame budget ${MAX_FRAME_ATTEMPTS}, ${coverage.repeated} repeated, ${coverage.inaccessible} inaccessible]`
  };
}

export function framesOf(top: FrameDocument): FrameDocument[] {
  return [top, ...[...top.children.values()].flatMap(framesOf)];
}

export async function evaluateInFrame(
  root: CdpDebugger,
  frame: FrameDocument,
  expression: string
): Promise<unknown> {
  const session = scopedDebugger(root, frame.sessionId);
  if (frame.world.kind === "main") {
    return session.sendCommand("Runtime.evaluate", { expression, returnByValue: false });
  }
  const world = await session.sendCommand(EXTRA_CDP.createIsolatedWorld, {
    frameId: frame.world.frameId,
    worldName: FIND_WORLD
  });
  const contextId = fieldOf(world, "executionContextId");
  if (typeof contextId !== "number") return undefined;
  return session.sendCommand("Runtime.evaluate", { expression, contextId, returnByValue: false });
}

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

function parseAxStates(rawProperties: unknown): string[] {
  if (!Array.isArray(rawProperties)) return [];
  const states: string[] = [];
  for (const prop of rawProperties) {
    if (!isRecord(prop) || typeof prop.name !== "string") continue;
    const val = fieldOf(prop.value, "value");
    if (prop.name === "checked") {
      if (val === true || val === "true") states.push("checked");
      else if (val === "mixed") states.push("checked=mixed");
    } else if (prop.name === "disabled" && val === true) {
      states.push("disabled");
    } else if (prop.name === "expanded") {
      if (val === true) states.push("expanded");
      else if (val === false) states.push("expanded=false");
    } else if (prop.name === "selected" && val === true) {
      states.push("selected");
    }
  }
  return states;
}

function parseAxNodes(raw: unknown): AxNode[] {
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
      states: parseAxStates(item.properties),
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
    .sendCommand("DOM.describeNode", { nodeId })
    .catch(() => undefined);
  const backend = fieldOf(fieldOf(described, "node"), "backendNodeId");
  return typeof backend === "number" ? backend : undefined;
}

export async function buildSnapshot(
  debuggerApi: CdpDebugger,
  sessions: FrameSessions,
  args: readonly string[]
): Promise<SnapshotResult> {
  const { interactive, compact, depth, scope } = parseSnapshotArgs(args);
  const { top, coverage } = await loadFrames(
    debuggerApi,
    sessions,
    depth !== undefined ? { depth: depth + 2 } : {}
  );
  let root = top.nodes[0];
  if (scope !== undefined) {
    const scopeBackend = await resolveScopeBackendNodeId(debuggerApi, scope);
    if (scopeBackend === undefined) {
      return { snapshot: "", refs: {}, refEntries: new Map() };
    }
    const matched = top.nodes.find((node) => node.backendDOMNodeId === scopeBackend);
    if (matched) root = matched;
  }
  const lines: string[] = [];
  const refs: Record<string, { role: string; name: string }> = {};
  const refEntries = new Map<string, RefEntry>();
  let nextRef = 1;

  const visit = (frame: FrameDocument, node: AxNode | undefined, level: number): void => {
    if (!node) return;
    if (depth !== undefined && level > depth) return;
    const roleLower = node.role.toLowerCase();
    const isInteractive = INTERACTIVE_ROLES.has(roleLower);
    const skip =
      node.ignored ||
      isRoleType(roleLower, "ignored") ||
      isRoleType(roleLower, "none") ||
      isRoleType(node.role, "InlineTextBox") ||
      (compact && isRoleType(roleLower, "generic") && !node.name && !node.value);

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
          sessionId: frame.sessionId,
          owners: frame.owners,
          role: roleLower,
          name: node.name
        });
        refTag = ` [ref=${key}]`;
      }
      const indent = "  ".repeat(interactive ? 0 : Math.max(0, level));
      const label = node.name ? ` ${JSON.stringify(node.name)}` : "";
      const val =
        node.value && node.value !== node.name ? ` value=${JSON.stringify(node.value)}` : "";
      const stateTags = node.states.map((state) => ` [${state}]`).join("");
      if (!isRoleType(node.role, "RootWebArea") || node.name.length > 0) {
        lines.push(`${indent}- ${node.role}${label}${val}${stateTags}${refTag}`);
        nextLevel = level + 1;
      }
    }
    for (const childId of node.childIds) visit(frame, frame.byId.get(childId), nextLevel);
    const child = frame.children.get(node.nodeId);
    if (child) visit(child, child.nodes[0], nextLevel);
  };

  visit(top, root, 0);
  if (coverage !== undefined) lines.unshift(coverage);
  return { snapshot: lines.join("\n"), refs, refEntries };
}

export async function resolveObjectId(
  debuggerApi: CdpDebugger,
  backendNodeId: number
): Promise<string> {
  let resolved: unknown;
  try {
    resolved = await debuggerApi.sendCommand("DOM.resolveNode", { backendNodeId });
  } catch (error) {
    if (error instanceof CdpAbortError) throw error;
    const message = errorText(error, "");
    if (/no node with given id|could not find node/iu.test(message)) {
      throw new CdpDomainError("Element is no longer attached to the page");
    }
    throw error;
  }
  const objectId = fieldOf(fieldOf(resolved, "object"), "objectId");
  if (typeof objectId !== "string") {
    throw new CdpDomainError("Element is no longer attached to the page");
  }
  return objectId;
}

const SCROLL_FUNCTION = `function () {
  this.scrollIntoView({ block: "center", inline: "center" });
  return true;
}`;

const RECT_FUNCTION = `function (scroll) {
  if (scroll) this.scrollIntoView({ block: "center", inline: "center" });
  const r = this.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}`;

const OWNER_METRICS_FUNCTION = `function () {
  const r = this.getBoundingClientRect();
  const style = getComputedStyle(this);
  const padLeft = parseFloat(style.paddingLeft) || 0;
  const padRight = parseFloat(style.paddingRight) || 0;
  const padTop = parseFloat(style.paddingTop) || 0;
  const padBottom = parseFloat(style.paddingBottom) || 0;
  return {
    x: r.left + this.clientLeft + padLeft,
    y: r.top + this.clientTop + padTop,
    innerWidth: Math.max(0, this.clientWidth - padLeft - padRight),
    innerHeight: Math.max(0, this.clientHeight - padTop - padBottom)
  };
}`;

type Quad = readonly [number, number, number, number, number, number, number, number];
type Point = { readonly x: number; readonly y: number };

function parseQuad(value: unknown): Quad | null {
  if (!Array.isArray(value) || value.length !== 8) return null;
  for (const coord of value) {
    if (typeof coord !== "number" || !Number.isFinite(coord)) return null;
  }
  return value as unknown as Quad;
}

function quadPoints(quad: Quad): readonly Point[] {
  return [
    { x: quad[0], y: quad[1] },
    { x: quad[2], y: quad[3] },
    { x: quad[4], y: quad[5] },
    { x: quad[6], y: quad[7] }
  ];
}

function mapPointThroughQuad(
  point: Point,
  innerWidth: number,
  innerHeight: number,
  quad: Quad
): Point {
  const u = point.x / innerWidth;
  const v = point.y / innerHeight;
  const w0 = (1 - u) * (1 - v);
  const w1 = u * (1 - v);
  const w2 = u * v;
  const w3 = (1 - u) * v;
  return {
    x: w0 * quad[0] + w1 * quad[2] + w2 * quad[4] + w3 * quad[6],
    y: w0 * quad[1] + w1 * quad[3] + w2 * quad[5] + w3 * quad[7]
  };
}

async function scrollNodeIntoView(dom: CdpDebugger, backendNodeId: number): Promise<void> {
  const objectId = await resolveObjectId(dom, backendNodeId);
  await dom.sendCommand("Runtime.callFunctionOn", {
    objectId,
    functionDeclaration: SCROLL_FUNCTION,
    returnByValue: true
  });
}

async function localRect(
  dom: CdpDebugger,
  backendNodeId: number,
  scroll: boolean
): Promise<ElementBox | null> {
  const objectId = await resolveObjectId(dom, backendNodeId);
  const called = await dom.sendCommand("Runtime.callFunctionOn", {
    objectId,
    functionDeclaration: RECT_FUNCTION,
    arguments: [{ value: scroll }],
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
    !Number.isFinite(y)
  )
    return null;
  return { x, y, width, height };
}

async function sessionScrollOffset(dom: CdpDebugger): Promise<Point> {
  const evaluated = await dom
    .sendCommand("Runtime.evaluate", {
      expression: "({ x: window.scrollX || 0, y: window.scrollY || 0 })",
      returnByValue: true
    })
    .catch(() => null);
  const value = fieldOf(fieldOf(evaluated, "result"), "value");
  if (!isRecord(value)) return { x: 0, y: 0 };
  const { x, y } = value;
  return typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y)
    ? { x, y }
    : { x: 0, y: 0 };
}

async function boxModelQuadInSessionViewport(
  dom: CdpDebugger,
  backendNodeId: number,
  box: "border" | "content"
): Promise<Quad | null> {
  const boxModel = await dom.sendCommand("DOM.getBoxModel", { backendNodeId }).catch(() => null);
  const quad = parseQuad(fieldOf(fieldOf(boxModel, "model"), box));
  if (!quad) return null;
  const scroll = await sessionScrollOffset(dom);
  return [
    quad[0] - scroll.x,
    quad[1] - scroll.y,
    quad[2] - scroll.x,
    quad[3] - scroll.y,
    quad[4] - scroll.x,
    quad[5] - scroll.y,
    quad[6] - scroll.x,
    quad[7] - scroll.y
  ];
}

interface OwnerFrameMetrics {
  readonly contentX: number;
  readonly contentY: number;
  readonly innerWidth: number;
  readonly innerHeight: number;
}

async function ownerFrameMetrics(
  dom: CdpDebugger,
  backendNodeId: number
): Promise<OwnerFrameMetrics | null> {
  const objectId = await resolveObjectId(dom, backendNodeId);
  const called = await dom.sendCommand("Runtime.callFunctionOn", {
    objectId,
    functionDeclaration: OWNER_METRICS_FUNCTION,
    returnByValue: true
  });
  const value = fieldOf(fieldOf(called, "result"), "value");
  if (!isRecord(value)) return null;
  const { x, y, innerWidth, innerHeight } = value;
  if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y))
    return null;
  return {
    contentX: x,
    contentY: y,
    innerWidth:
      typeof innerWidth === "number" && Number.isFinite(innerWidth) && innerWidth > 0
        ? innerWidth
        : 0,
    innerHeight:
      typeof innerHeight === "number" && Number.isFinite(innerHeight) && innerHeight > 0
        ? innerHeight
        : 0
  };
}

export async function resolveElementBox(
  target: ElementTarget,
  { scroll = false }: { readonly scroll?: boolean } = {}
): Promise<ElementBox | null> {
  if (scroll) {
    for (const owner of target.owners) await scrollNodeIntoView(owner.dom, owner.backendNodeId);
  }
  const rect = await localRect(target.dom, target.backendNodeId, scroll);
  if (!rect || rect.width <= 0 || rect.height <= 0) return null;
  if (target.owners.length === 0) return rect;

  const targetQuad = await boxModelQuadInSessionViewport(
    target.dom,
    target.backendNodeId,
    "border"
  );
  if (targetQuad !== null) {
    let corners = quadPoints(targetQuad);
    let childSessionId = target.sessionId;
    for (let index = target.owners.length - 1; index >= 0; index -= 1) {
      const owner = target.owners[index];
      if (!owner || owner.sessionId === childSessionId) continue;
      childSessionId = owner.sessionId;
      const metrics = await ownerFrameMetrics(owner.dom, owner.backendNodeId);
      if (!metrics) return null;
      const ownerQuad =
        metrics.innerWidth > 0 && metrics.innerHeight > 0
          ? await boxModelQuadInSessionViewport(owner.dom, owner.backendNodeId, "content")
          : null;
      corners =
        ownerQuad !== null
          ? corners.map((point) =>
              mapPointThroughQuad(point, metrics.innerWidth, metrics.innerHeight, ownerQuad)
            )
          : corners.map((point) => ({
              x: point.x + metrics.contentX,
              y: point.y + metrics.contentY
            }));
    }
    const xs = corners.map((point) => point.x);
    const ys = corners.map((point) => point.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const width = maxX - minX;
    const height = maxY - minY;
    return width > 0 && height > 0 ? { x: minX, y: minY, width, height } : null;
  }

  let x = rect.x;
  let y = rect.y;
  for (const owner of target.owners) {
    const metrics = await ownerFrameMetrics(owner.dom, owner.backendNodeId);
    if (!metrics) return null;
    x += metrics.contentX;
    y += metrics.contentY;
  }
  return { x, y, width: rect.width, height: rect.height };
}

export async function captureScreenshotToFile(
  debuggerApi: CdpDebugger,
  args: readonly string[],
  refEntries: ReadonlyMap<string, RefEntry>,
  cleanup: CdpDebugger
): Promise<Record<string, unknown>> {
  const filePath = args.find((arg) => !arg.startsWith("--"));
  const annotated = hasScreenshotFlag(args, SCREENSHOT_FLAG.annotate);
  let overlayAdded = false;
  if (annotated && refEntries.size > 0) {
    const entries = [...refEntries.entries()].slice(0, 120);
    const resolved = await Promise.all(
      entries.map(async ([ref, entry]) => {
        const box = await resolveElementBox(elementTarget(debuggerApi, entry)).catch(
          tolerate(null)
        );
        return box ? { label: ref, box } : null;
      })
    );
    const badges = resolved.filter(
      (item): item is { label: string; box: ElementBox } => item !== null
    );
    if (badges.length > 0) {
      await debuggerApi
        .sendCommand("Runtime.evaluate", {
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
        .catch(tolerate(undefined));
      overlayAdded = true;
    }
  }
  try {
    const reply = await debuggerApi.sendCommand("Page.captureScreenshot", { format: "png" });
    const base64 = fieldOf(reply, "data");
    if (typeof base64 !== "string" || base64.length === 0) {
      throw new Error("Screenshot capture returned no image");
    }
    if (filePath !== undefined) {
      await fs.writeFile(filePath, Buffer.from(base64, "base64"));
      return { path: filePath, base64 };
    }
    return { base64 };
  } finally {
    if (overlayAdded) {
      await cleanup
        .sendCommand("Runtime.evaluate", {
          expression: 'document.getElementById("__arden-annotate-overlay")?.remove()',
          returnByValue: true
        })
        .catch(() => undefined);
    }
  }
}
