import { chosenColour } from "@/components/domain/space-mark/spaceLook";
import { after, afterFrames, oncePerFrame, type Cancel } from "@/lib/dom/schedule";
import type { SpaceMarkLook, SpaceMarkMedium } from "@arden-hq/protocol/spaces";
import type { MarkCues, MarkFrame, MarkWorkerRequest } from "./causticFrames";
import { lensTerms, MEDIUM_SLOT, type LensTerms } from "./spaceLook";
import { colourPair, keySeed, spaceHue, STOPPED_GREY, type Rgb } from "./spacePalette";
import { approach, approachRgb, blend, flowSpeed, LENS_KEYS, sheenSweep } from "./causticMotion";
import { lightTrack, paintLight, watchLightRoom, type LightTrack } from "./causticLight";
import { reduceMotion, subscribeReduceMotion } from "@/lib/motion/reduceMotion";
import { isWindowPresented, subscribeWindowPresentation } from "@/lib/dom/windowPresentation";
import { rootThemeIsDark } from "@/lib/theme/rootTheme";

export const SPACE_MARK_STATE = {
  idle: "idle",
  working: "working",
  blocked: "blocked",
  asking: "asking",
  finished: "finished",
  failed: "failed",
  stopped: "stopped"
} as const;
export type SpaceMarkState = (typeof SPACE_MARK_STATE)[keyof typeof SPACE_MARK_STATE];

export type SpaceMarkBeat = "finished" | "failed";

export function spaceMarkState({
  working,
  blocked,
  asking,
  beat
}: {
  readonly working: boolean;
  readonly blocked: boolean;
  readonly asking: boolean;
  readonly beat: SpaceMarkBeat | undefined;
}): SpaceMarkState {
  if (working) return blocked ? "blocked" : "working";
  if (asking) return "asking";
  return beat ?? "idle";
}

const SLOT: Record<SpaceMarkState, number> = {
  idle: 0,
  working: 1,
  asking: 2,
  stopped: 3,
  blocked: 4,
  finished: 0,
  failed: 0
};
const SLOTS = 5;

const EASE_RATE = 2.5;
const LENS_EASE_RATE = 5;

const REST_AIM = [0.42, -0.19] as const;
const WORK_AIM = [-0.34, 0.3] as const;
const FULL = { active: 1, gain: 1 };
function monoLift(medium: SpaceMarkMedium, dark: boolean): typeof FULL {
  if (dark) return { active: 0.5, gain: medium === "pool" ? 1 : 0.5 };
  return { active: 0.15, gain: medium === "swell" ? 0.2 : 0.45 };
}
const smooth = (weight: number) => weight * weight * (3 - 2 * weight);
const bump = (since: number, length: number) =>
  since >= 0 && since < length ? Math.sin((Math.PI * since) / length) : 0;
const SETTLED = 99;
const ASK_MOTION_S = 4;
export const BEAT_S = 2.5;
const BEAT_SHEEN_S = 1.6;
const BEAT_SHIVER_S = 1.2;
const BLOCKED_GREY = 0.3;

function restsAt(state: SpaceMarkState, since: number): boolean {
  switch (state) {
    case SPACE_MARK_STATE.idle:
    case SPACE_MARK_STATE.stopped:
    case SPACE_MARK_STATE.blocked:
      return true;
    case SPACE_MARK_STATE.finished:
    case SPACE_MARK_STATE.failed:
      return since >= BEAT_S;
    case SPACE_MARK_STATE.working:
    case SPACE_MARK_STATE.asking:
      return false;
  }
}

const TRANSITION_FPS = 30;
const WORKING_FPS = 30;
const VSYNC_SLACK_MS = 8;

export interface MarkEntry {
  readonly canvas: HTMLCanvasElement;
  readonly light: HTMLElement | null;
  readonly key: string;
  state: SpaceMarkState;
  look: SpaceMarkLook;
  contrast: boolean;
  readonly surface: (typeof MARK_SURFACE)[keyof typeof MARK_SURFACE];
}

const MARK_SURFACE = { page: "page", inverse: "inverse" } as const;

interface Appearance {
  readonly still: boolean;
  readonly density: number;
}

interface Live {
  readonly id: number;
  visible: boolean;
  painted: boolean;
  dark: boolean;
  width: number;
  readonly weights: number[];
  time: number;
  phase: number;
  since: number;
  resting: boolean;
  held: boolean;
  steady: boolean;
  tint: Rgb | undefined;
  ink: Rgb | undefined;
  glass: Rgb | undefined;
  light: LightTrack | undefined;
  lens: LensTerms;
  drawn: string;
}

const entries = new Map<MarkEntry, Live>();
const WORKER_FAILED = "failed";
const VISIBILITY_PROPERTY = "visibility";
const MODAL_SCRIM_OPEN = '[data-shared-modal-scrim][data-overlay-state="open"]';
const MODAL_LAYER_OPEN = '[data-overlay-layer="modal"][data-overlay-state="open"]';

function isScrimOpen(): boolean {
  return document.querySelector(MODAL_SCRIM_OPEN) !== null;
}

function isMarkPainted(canvas: HTMLCanvasElement, scrimOpen: boolean): boolean {
  if (!canvas.checkVisibility({ visibilityProperty: true })) return false;
  if (!scrimOpen) return true;
  return canvas.closest(MODAL_LAYER_OPEN) !== null;
}

function isMarkDark(canvas: HTMLCanvasElement, fallbackDark: boolean): boolean {
  const theme = canvas.closest<HTMLElement>("[data-theme]")?.dataset["theme"];
  if (theme === "dark") return true;
  if (theme === "light") return false;
  return fallbackDark;
}

function hasPaintedEntry(): boolean {
  for (const live of entries.values()) if (live.painted) return true;
  return false;
}
let worker: Worker | typeof WORKER_FAILED | undefined;
let inFlight = false;
let nextId = 0;
const canvasIds = new WeakMap<HTMLCanvasElement, number>();
let wake: Cancel | undefined;
let last = 0;
let cadenceMs = 1000 / TRANSITION_FPS;
interface Observers {
  readonly onScreen: IntersectionObserver;
  readonly sized: ResizeObserver;
}
let observers: Observers | undefined;
function observersOf(): Observers {
  if (observers) return observers;
  const onScreen = new IntersectionObserver((changes) => {
    for (const change of changes)
      for (const [entry, live] of entries)
        if (entry.canvas === change.target) live.visible = change.isIntersecting;
    start();
  });
  const sized = new ResizeObserver((changes) => {
    for (const change of changes)
      for (const [entry, live] of entries)
        if (entry.canvas === change.target) live.width = change.contentRect.width;
    start();
  });
  const refreshVisibility = () => {
    const scrimOpen = isScrimOpen();
    const fallbackDark = rootThemeIsDark();
    let anyPainted = false;
    for (const [entry, live] of entries) {
      live.painted = isMarkPainted(entry.canvas, scrimOpen);
      live.dark = isMarkDark(entry.canvas, fallbackDark);
      if (live.painted) anyPainted = true;
    }
    if (anyPainted) start();
    else stop();
  };
  const scheduleRefresh = oncePerFrame(refreshVisibility);
  document.addEventListener("transitionend", (event) => {
    if (event.propertyName === VISIBILITY_PROPERTY) scheduleRefresh.request();
  });
  new MutationObserver(() => scheduleRefresh.request()).observe(document.documentElement, {
    attributes: true,
    subtree: true,
    attributeFilter: ["data-theme", "inert", "data-overlay-state"]
  });
  if (document.body) {
    new MutationObserver(() => scheduleRefresh.request()).observe(document.body, {
      childList: true
    });
  }
  subscribeWindowPresentation(() => {
    if (isWindowPresented()) start();
    else stop();
  });
  subscribeReduceMotion(start);
  observers = { onScreen, sized };
  return observers;
}

function slotWeights(state: SpaceMarkState): number[] {
  return Array.from({ length: SLOTS }, (_, index) => (index === SLOT[state] ? 1 : 0));
}

export function setMarkState(entry: MarkEntry, state: SpaceMarkState): void {
  const changed = entry.state !== state;
  entry.state = state;
  const live = entries.get(entry);
  if (live && live.drawn === "") {
    live.weights.splice(0, SLOTS, ...slotWeights(state));
    live.phase = live.time * flowSpeed(live.weights);
  } else if (live && changed) {
    live.since = 0;
    live.held = false;
  }
  start();
}

export function setMarkLook(entry: MarkEntry, look: SpaceMarkLook): void {
  entry.look = look;
  const live = entries.get(entry);
  if (live && live.drawn === "") live.lens = lensOf(look);
  start();
}

export function warmMarks(): void {
  try {
    workerOf()?.postMessage({ kind: "warm" } satisfies MarkWorkerRequest);
  } catch {}
}

export function registerMark(entry: MarkEntry): () => void {
  if (
    typeof Worker === "undefined" ||
    typeof entry.canvas.transferControlToOffscreen !== "function"
  )
    return () => {};
  const connection = mountCanvas(entry.canvas);
  if (!connection) return () => {};
  const { worker, id } = connection;
  const weights = slotWeights(entry.state);
  const time = (keySeed(entry.key) % 1000) / 7;
  entries.set(entry, {
    id,
    visible: false,
    painted: isMarkPainted(entry.canvas, isScrimOpen()),
    dark: isMarkDark(entry.canvas, rootThemeIsDark()),
    width: 0,
    weights,
    time,
    phase: time * flowSpeed(weights),
    since: SETTLED,
    resting: false,
    held: false,
    steady: false,
    tint: undefined,
    ink: undefined,
    glass: undefined,
    light: entry.light ? lightTrack() : undefined,
    lens: lensOf(entry.look),
    drawn: ""
  });
  const { onScreen, sized } = observersOf();
  onScreen.observe(entry.canvas);
  sized.observe(entry.canvas);
  const unwatchRoom = entry.light ? watchLightRoom(entry.light) : undefined;
  firstFrames.push(entry);
  if (firstFrames.length === 1) queueMicrotask(drawFirstFrames);
  return () => {
    unwatchRoom?.();
    onScreen.unobserve(entry.canvas);
    sized.unobserve(entry.canvas);
    entries.delete(entry);
    if (entries.size === 0) stop();
    queueMicrotask(() => {
      if ([...entries.keys()].some((current) => current.canvas === entry.canvas)) return;
      worker.postMessage({ kind: "remove", id } satisfies MarkWorkerRequest);
      canvasIds.delete(entry.canvas);
    });
  };
}

function mountCanvas(element: HTMLCanvasElement): { worker: Worker; id: number } | undefined {
  try {
    const worker = workerOf();
    if (!worker) return undefined;
    const previous = canvasIds.get(element);
    if (previous !== undefined) return { worker, id: previous };
    const id = ++nextId;
    const canvas = element.transferControlToOffscreen();
    worker.postMessage({ kind: "mount", id, canvas } satisfies MarkWorkerRequest, [canvas]);
    canvasIds.set(element, id);
    return { worker, id };
  } catch {
    return undefined;
  }
}

const firstFrames: MarkEntry[] = [];

function drawFirstFrames(): void {
  const entering = firstFrames.splice(0);
  const worker = workerOf();
  if (!worker) return;
  const appearance = currentAppearance();
  const frames: MarkFrame[] = [];
  for (const entry of entering) {
    const live = entries.get(entry);
    if (!live) continue;
    live.width = entry.canvas.offsetWidth;
    const frame = draw(entry, live, 0, appearance, true);
    if (frame) frames.push(frame);
  }
  if (frames.length === 0) return;
  inFlight = true;
  worker.postMessage({ kind: "draw", frames } satisfies MarkWorkerRequest);
}

function currentAppearance(): Appearance {
  return {
    still: reduceMotion(),
    density: Math.min(2, devicePixelRatio || 1)
  };
}

function frameMs(steady: boolean): number {
  return 1000 / (steady ? WORKING_FPS : TRANSITION_FPS);
}

function start(): void {
  if (
    wake !== undefined ||
    inFlight ||
    worker === WORKER_FAILED ||
    entries.size === 0 ||
    !hasPaintedEntry() ||
    !isWindowPresented()
  )
    return;
  const wait = Math.max(0, cadenceMs - (performance.now() - last) - VSYNC_SLACK_MS);
  wake = after(wait, () => {
    wake = afterFrames(1, tick);
  });
}

function stop(): void {
  wake?.();
  wake = undefined;
}

function workerOf(): Worker | undefined {
  if (worker === WORKER_FAILED) return undefined;
  if (worker !== undefined) return worker;
  const made = new Worker(new URL("./caustic.worker.ts", import.meta.url), { type: "module" });
  made.addEventListener("message", () => {
    if (worker !== made) return;
    inFlight = false;
    start();
  });
  made.addEventListener("error", () => {
    if (worker !== made) return;
    made.terminate();
    worker = WORKER_FAILED;
    inFlight = false;
    stop();
  });
  worker = made;
  return made;
}

function tick(now: number): void {
  wake = undefined;
  const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  const worker = workerOf();
  if (!worker) return;
  const appearance = currentAppearance();
  const frames: MarkFrame[] = [];
  let steady = true;
  for (const [entry, live] of entries) {
    if (!live.visible || !live.painted) continue;
    const next = draw(entry, live, dt, appearance, false);
    if (!next) continue;
    frames.push(next);
    steady &&= live.steady;
  }
  cadenceMs = frameMs(steady);
  if (frames.length === 0) return;
  inFlight = true;
  worker.postMessage({ kind: "draw", frames } satisfies MarkWorkerRequest);
}

const lensCache = new WeakMap<SpaceMarkLook, LensTerms>();
function lensOf(look: SpaceMarkLook): LensTerms {
  let terms = lensCache.get(look);
  if (!terms) {
    terms = lensTerms(look);
    lensCache.set(look, terms);
  }
  return terms;
}
const lookKeys = new WeakMap<SpaceMarkLook, string>();
function lookKey(look: SpaceMarkLook): string {
  let key = lookKeys.get(look);
  if (key === undefined) {
    key = JSON.stringify(look);
    lookKeys.set(look, key);
  }
  return key;
}

function draw(
  entry: MarkEntry,
  live: Live,
  elapsed: number,
  { still, density }: Appearance,
  first: boolean
): MarkFrame | undefined {
  const dark = live.dark !== (entry.surface === MARK_SURFACE.inverse);
  if (live.width < 2 || !entry.canvas.isConnected) return undefined;
  const slot = SLOT[entry.state];
  const dt = elapsed;
  const ease = still ? 1 : 1 - Math.exp(-dt * EASE_RATE);
  for (let index = 0; index < SLOTS; index++)
    live.weights[index] = approach(live.weights[index] ?? 0, index === slot ? 1 : 0, ease);
  const { look, state } = entry;
  const colour = entry.contrast ? "mono" : chosenColour(look);
  const own = colour === null ? spaceHue(entry.key) : colourPair(colour);
  const [wi = 0, ww = 0, wa = 0, ws = 0, wb = 0] = live.weights.map(smooth);
  const wl = ww + wb;
  const beatAt = still ? SETTLED : live.since;
  const shiver = state === SPACE_MARK_STATE.failed ? bump(beatAt, BEAT_SHIVER_S) : 0;
  const pass = state === SPACE_MARK_STATE.finished ? bump(beatAt, BEAT_SHEEN_S) : 0;
  const grey = 0.85 * ws + BLOCKED_GREY * wb + 0.35 * shiver;
  const glass = blend(own.dark, STOPPED_GREY.dark, grey);
  const tint = dark ? glass : ([1, 1, 1] as const);
  const ink = dark ? ([0, 0, 0] as const) : blend(own.light, STOPPED_GREY.light, grey);
  live.tint = approachRgb(live.tint, tint, ease);
  live.ink = approachRgb(live.ink, ink, ease);
  live.glass = approachRgb(live.glass, glass, ease);
  const target = lensOf(look);
  const lensEase = still ? 1 : 1 - Math.exp(-dt * LENS_EASE_RATE);
  live.lens = {
    zoom: approach(live.lens.zoom, target.zoom, lensEase),
    split: approach(live.lens.split, target.split, lensEase),
    sharp: approach(live.lens.sharp, target.sharp, lensEase)
  };
  const px = Math.round(live.width * density);
  const signature = `${entry.state}|${lookKey(look)}|${dark}|${px}`;
  const landed =
    live.weights.every((value, index) => value === (index === slot ? 1 : 0)) &&
    live.tint === tint &&
    live.ink === ink &&
    live.glass === glass &&
    LENS_KEYS.every((name) => live.lens[name] === target[name]);
  const settled = (still || live.held || restsAt(state, live.since)) && landed;
  const unchanged = settled && live.resting && live.drawn === signature;
  live.resting = settled;
  live.steady = state === SPACE_MARK_STATE.working && landed && live.since >= BEAT_S;
  if (unchanged) return undefined;
  live.drawn = signature;
  if (!still && !live.held) {
    const step = dt * ((live.weights[1] ?? 0) + (live.weights[2] ?? 0));
    const sweep = sheenSweep(live.time);
    live.time += step;
    live.phase += step * flowSpeed(live.weights);
    live.since += dt;
    const crossed = sweep < 0.5 && sheenSweep(live.time) >= 0.5;
    if (state === SPACE_MARK_STATE.asking && live.since >= ASK_MOTION_S && crossed) {
      live.time -= 2 * (sheenSweep(live.time) - 0.5);
      live.held = true;
    }
  }
  const dense = look.medium !== "pool";
  const lift = colour === "mono" && !entry.contrast ? monoLift(look.medium, dark) : FULL;
  const sharp = live.lens.sharp * (1 + 0.3 * wa - 0.2 * ws) * (look.medium === "swell" ? 0.45 : 1);
  const active = (0.8 * wl + (dark ? 1.3 : 1.1) * wa + 0.3 * ws) * lift.active * (dense ? 0.85 : 1);
  const gain =
    (dark ? 1.5 + 2.9 * active : 1.15 + 1.75 * active) *
    (Math.max(sharp, 6) / 8) ** 0.9 *
    lift.gain *
    (dense && dark ? 0.55 * (1 - 0.4 * ws) : 1) *
    (1 - BLOCKED_GREY * wb);
  const nudge = still || state !== SPACE_MARK_STATE.asking ? 0 : bump(live.since, 1.2);
  const sheenPos =
    pass > 0
      ? -1.5 + 3 * Math.min(1, beatAt / BEAT_SHEEN_S)
      : -1.5 + 3 * (still ? 0.5 : sheenSweep(live.time));
  const cues: MarkCues = {
    gain: Math.max(0.15, gain),
    fringe: 0.3 - 0.2 * ws,
    gather: 0.33 * wa,
    blur: 0.02 * wl,
    glint: 0.3 * wi + 0.4 * wl + 1.7 * wa + 0.8 * pass,
    light: 0.6 * wl + 2.2 * wa + 1.2 * pass,
    sheen: wa + pass,
    sheenPos,
    aim: [(wi + wa) * REST_AIM[0] + wl * WORK_AIM[0], (wi + wa) * REST_AIM[1] + wl * WORK_AIM[1]],
    shift: [
      0.015 * wa - 0.03 * wl + 0.012 * shiver * Math.sin(beatAt * 30),
      -0.006 * wa + 0.02 * wl
    ],
    turn: [-wa * (1.2 + 0.15 * nudge) + wl * 0.7, 0.25 * wl + 0.12 * wa]
  };
  const frame: MarkFrame = {
    id: live.id,
    px,
    width: live.width,
    density,
    dark,
    time: live.time,
    phase: live.phase,
    tint: live.tint,
    ink: live.ink,
    lens: {
      ...live.lens,
      zoom: live.lens.zoom * (dense ? 0.6 : 1),
      split: live.lens.split * (1 - 0.35 * wa + 0.5 * wl),
      sharp
    },
    cues,
    medium: MEDIUM_SLOT[look.medium],
    first
  };
  if (entry.light && live.light)
    paintLight(entry.light, live.light, {
      frame,
      dt,
      still,
      glass: live.glass,
      weights: { rest: wi, working: ww, asking: wa, quiet: ws + wb, beat: pass, falter: shiver }
    });
  return frame;
}

if (import.meta.hot) {
  import.meta.hot.accept(() => window.location.reload());
  import.meta.hot.dispose(() => {
    stop();
    if (worker !== undefined && worker !== WORKER_FAILED) worker.terminate();
  });
}
