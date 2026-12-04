import { MARK_BLEED, MARK_LENS_REACH, type MarkFrame } from "./causticFrames";
import type { Rgb } from "./spacePalette";

const TAU = Math.PI * 2;
const POOL = 0.62;
const GRID = 7;
const SPEC_CAP = 0.92;
const SHEEN_AXIS = [0.857, -0.514] as const;
const GLINT_AT = [0, 0.2, 0.5] as const;

const LIGHT_SURFACE = {
  dark: { response: 0.7, lift: 1, hueGamma: 1.8 },
  light: { response: 0.45, lift: 0.75, hueGamma: 1 }
} as const;
const LIGHT_LIFT = { rest: 0.55, working: 1, asking: 1.15, beat: 0.4 } as const;
const LIGHT_SPILL = { rest: 0.6, working: 1, asking: 1, beat: 0.5 } as const;
const LIGHT_SUPPORT = 4;
const LIGHT_FALTER = 0.6;
const LIGHT_SETTLE_S = 0.4;
const LIGHT_DRIFT = 0.25;
const PROFILE_STOPS = [0, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 3.5, 4] as const;

const smoothstep = (from: number, to: number, value: number) => {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
};
const fract = (value: number) => value - Math.floor(value);
const wrap = (value: number) => value - TAU * Math.floor(value / TAU);

function caust(x: number, y: number, time: number, scale: number, sharp: number): number {
  const px = wrap(x * scale * TAU) - 250;
  const py = wrap(y * scale * TAU) - 250;
  let ix = px;
  let iy = py;
  let sum = 1;
  for (let step = 0; step < 4; step++) {
    const tt = time * (1 - 3.5 / (step + 1));
    const nx = px + Math.cos(tt - ix) + Math.sin(tt + iy);
    const ny = py + Math.sin(tt - iy) + Math.cos(tt + ix);
    ix = nx;
    iy = ny;
    sum += 1 / Math.hypot(px / (Math.sin(ix + tt) / 0.005), py / (Math.cos(iy + tt) / 0.005));
  }
  return Math.abs(1.17 - (sum / 4) ** 1.4) ** sharp;
}

const hash = (x: number, y: number) => fract(Math.sin(x * 127.1 + y * 311.7) * 43758.5453);

function valueNoise(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smoothstep(0, 1, x - ix);
  const fy = smoothstep(0, 1, y - iy);
  const top = hash(ix, iy) + (hash(ix + 1, iy) - hash(ix, iy)) * fx;
  const bottom = hash(ix, iy + 1) + (hash(ix + 1, iy + 1) - hash(ix, iy + 1)) * fx;
  return top + (bottom - top) * fy;
}

function fbm(x: number, y: number): number {
  let sum = 0;
  let amplitude = 0.5;
  for (let octave = 0; octave < 4; octave++) {
    sum += amplitude * valueNoise(x, y);
    x = x * 2.03 + 1.7;
    y = y * 2.03 + 9.2;
    amplitude *= 0.5;
  }
  return sum;
}

function swell(x: number, y: number, time: number, sharp: number): number {
  const qx = x + 0.15 * fbm(x * 1.6 + time * 0.05, y * 1.6 + time * 0.05);
  const qy = y + 0.15 * fbm(x * 1.6 + 4 - time * 0.05, y * 1.6 + 1 - time * 0.05);
  let light = 0;
  for (let train = 0; train < 6; train++) {
    const angle = 0.6 + 0.22 * (hash(train, 2) * 2 - 1);
    const k = 10 + train * 3;
    const phase =
      (Math.cos(angle) * qx + Math.sin(angle) * qy) * k -
      Math.sqrt(9.8 * k) * 0.2 * time +
      train * 1.7;
    light += Math.exp(sharp * 0.8 * (Math.sin(phase) - 1)) / (1 + train * 0.15);
  }
  light *= 0.75 + 0.35 * 0.35;
  return 0.05 + light * 0.65 + light * light * 0.22;
}

type Vec3 = readonly [number, number, number];

function turn([x, y, z]: Vec3, [a, b]: readonly [number, number]): Vec3 {
  const ax = x * Math.cos(a) + z * Math.sin(a);
  const az = -x * Math.sin(a) + z * Math.cos(a);
  return [ax, y * Math.cos(b) - az * Math.sin(b), y * Math.sin(b) + az * Math.cos(b)];
}

function turnBack([x, y, z]: Vec3, [a, b]: readonly [number, number]): Vec3 {
  const by = y * Math.cos(-b) - z * Math.sin(-b);
  const bz = y * Math.sin(-b) + z * Math.cos(-b);
  return [x * Math.cos(-a) + bz * Math.sin(-a), by, -x * Math.sin(-a) + bz * Math.cos(-a)];
}

interface LightField {
  readonly energy: number;
  readonly x: number;
  readonly y: number;
}

function sampleLight(frame: MarkFrame): LightField {
  const { cues, lens, dark } = frame;
  const swellMedium = frame.medium > 0.5;
  const webTime = frame.phase + 3;
  const swellTime = frame.time * 0.9 + frame.phase * 2;
  const scale = 0.3 * (0.7 + 0.3 * Math.min(1, frame.width / MARK_BLEED / 120)) * lens.zoom;
  const aimLength = Math.hypot(cues.aim[0], cues.aim[1]) || 1;
  const aimX = cues.aim[0] / aimLength;
  const aimY = cues.aim[1] / aimLength;
  const lean = cues.light * (dark ? 0.5 : -0.22);
  const turning = Math.abs(cues.turn[0]) + Math.abs(cues.turn[1]) > 0.002;
  const glint = turnBack(GLINT_AT, cues.turn);
  const glintSeen = smoothstep(0.02, 0.25, glint[2]);
  let total = 0;
  let weightX = 0;
  let weightY = 0;
  let count = 0;
  for (let column = 0; column < GRID; column++)
    for (let row = 0; row < GRID; row++) {
      const x = (((column + 0.5) / GRID) * 2 - 1) * POOL;
      const y = (((row + 0.5) / GRID) * 2 - 1) * POOL;
      const r = Math.hypot(x, y);
      if (r >= POOL) continue;
      count++;
      const dx = cues.aim[0] - x;
      const dy = cues.aim[1] - y;
      const gather = cues.gather * Math.exp(-(dx * dx + dy * dy) / 0.42);
      let qx = x + dx * gather;
      let qy = y + dy * gather;
      if (turning) {
        const turned = turn([x, y, Math.sqrt(Math.max(0.36 - r * r, 0))], cues.turn);
        qx += turned[0] - x;
        qy += turned[1] - y;
      }
      const pool = smoothstep(POOL, 0.42, r);
      const light = swellMedium
        ? (Math.max(
            swell(qx * lens.zoom, qy * lens.zoom, swellTime, lens.sharp) * pool * 0.85 - 0.1,
            0
          ) /
            0.9) *
          1.6
        : (0.05 + Math.min(3, caust(qx, qy, webTime, scale, lens.sharp)) * 1.56) * pool * 0.8;
      const edge = smoothstep(0.66, 0.36, r);
      const flux =
        light * Math.max(0, 1 + (lean * (x * aimX + y * aimY)) / POOL) * edge * cues.gain;
      let value = 1 - Math.exp(-(flux ** 1.05) * 2.4);
      if (dark) {
        const gx = x - glint[0];
        const gy = y - glint[1];
        const spread = gx * gx + gy * gy;
        const band = ((x * SHEEN_AXIS[0] + y * SHEEN_AXIS[1]) / POOL - cues.sheenPos) / 0.3;
        const spec = Math.min(
          SPEC_CAP,
          edge *
            smoothstep(0.6, 0.44, r) *
            (cues.glint *
              glintSeen *
              (0.5 * Math.exp(-spread / 0.03) + 0.3 * Math.exp(-spread / 0.14)) +
              Math.exp(-band * band) * cues.sheen * 0.6)
        );
        value = (1 - Math.exp(-flux)) * (1 - spec) + spec;
      }
      total += value;
      weightX += value * x;
      weightY += value * y;
    }
  if (total <= 0) return { energy: 0, x: 0, y: 0 };
  return { energy: total / count, x: weightX / total, y: weightY / total };
}

function lightProfile(distance: number): number {
  const fade = Math.max(0, 1 - (distance / LIGHT_SUPPORT) ** 4);
  return (1 + distance * distance) ** -1.5 * fade * fade;
}

interface LightWeights {
  readonly rest: number;
  readonly working: number;
  readonly asking: number;
  readonly quiet: number;
  readonly beat: number;
  readonly falter: number;
}

export interface LightTrack {
  energy: number | undefined;
  x: number;
  y: number;
  painted: string;
}

export function lightTrack(): LightTrack {
  return { energy: undefined, x: 0, y: 0, painted: "" };
}

export function paintLight(
  element: HTMLElement,
  track: LightTrack,
  {
    frame,
    dt,
    still,
    glass,
    weights
  }: {
    readonly frame: MarkFrame;
    readonly dt: number;
    readonly still: boolean;
    readonly glass: Rgb;
    readonly weights: LightWeights;
  }
): void {
  const field = sampleLight(frame);
  const settle = still || track.energy === undefined ? 1 : 1 - Math.exp(-dt / LIGHT_SETTLE_S);
  track.energy =
    (track.energy ?? field.energy) + (field.energy - (track.energy ?? field.energy)) * settle;
  track.x += (field.x - track.x) * settle;
  track.y += (field.y - track.y) * settle;
  const surface = frame.dark ? LIGHT_SURFACE.dark : LIGHT_SURFACE.light;
  const size = frame.width / MARK_BLEED;
  const rim = size / 2;
  const lift =
    (LIGHT_LIFT.rest * (weights.rest + weights.quiet) +
      LIGHT_LIFT.working * weights.working +
      LIGHT_LIFT.asking * weights.asking +
      LIGHT_LIFT.beat * weights.beat) *
    surface.lift;
  const height = Math.max(0.05, lift) * rim;
  const spill =
    LIGHT_SPILL.rest * weights.rest +
    LIGHT_SPILL.working * weights.working +
    LIGHT_SPILL.asking * weights.asking +
    LIGHT_SPILL.beat * weights.beat;
  const emitted = surface.response * track.energy * spill * (1 - LIGHT_FALTER * weights.falter);
  const level = emitted / Math.max(1e-3, lightProfile(rim / height));
  const lensScale = frame.width / (2 * MARK_LENS_REACH);
  const drift = LIGHT_DRIFT * size;
  const x = Math.max(-drift, Math.min(drift, track.x * lensScale));
  const y = Math.max(-drift, Math.min(drift, -track.y * lensScale));
  const top = Math.max(glass[0], glass[1], glass[2], 1e-3);
  const channel = (value: number) => Math.round(255 * (value / top) ** surface.hueGamma);
  const colour = `${channel(glass[0])} ${channel(glass[1])} ${channel(glass[2])}`;
  const stops = PROFILE_STOPS.map(
    (distance) =>
      `rgb(var(--space-light-rgb) / ${Math.min(1, level * lightProfile(distance)).toFixed(3)}) ${(distance * height).toFixed(2)}px`
  ).join(", ");
  const image =
    emitted < 0.002
      ? "none"
      : `radial-gradient(circle at calc(50% + ${x.toFixed(2)}px) calc(50% + ${y.toFixed(2)}px), ${stops})`;
  const painted = `${colour}|${image}`;
  if (painted === track.painted) return;
  track.painted = painted;
  element.style.setProperty("--space-light-rgb", colour);
  element.style.backgroundImage = image;
}

const ROOM_SIDES = ["left", "right", "top", "bottom"] as const;

function clips(element: Element, axis: "overflowX" | "overflowY"): boolean {
  return getComputedStyle(element)[axis] !== "visible";
}

function clipOf(element: HTMLElement, axis: "overflowX" | "overflowY"): HTMLElement | undefined {
  for (let parent = element.parentElement; parent; parent = parent.parentElement)
    if (clips(parent, axis)) return parent;
  return undefined;
}

function measureRoom(element: HTMLElement): void {
  const mark = element.parentElement;
  if (!mark) return;
  const box = mark.getBoundingClientRect();
  const centreX = box.left + box.width / 2;
  const centreY = box.top + box.height / 2;
  const across = clipOf(mark, "overflowX");
  const along = clipOf(mark, "overflowY");
  const room = { left: Infinity, right: Infinity, top: Infinity, bottom: Infinity };
  if (across) {
    const edge = across.getBoundingClientRect();
    room.left = centreX - (edge.left + across.clientLeft) + across.scrollLeft;
    room.right = edge.left + across.clientLeft + across.clientWidth - centreX;
  }
  if (along) {
    const edge = along.getBoundingClientRect();
    room.top = centreY - (edge.top + along.clientTop) + along.scrollTop;
    if (along.scrollHeight <= along.clientHeight)
      room.bottom = edge.top + along.clientTop + along.clientHeight - centreY;
  }
  for (const side of ROOM_SIDES) {
    const value = room[side];
    if (Number.isFinite(value))
      element.style.setProperty(`--space-light-room-${side}`, `${Math.max(0, value).toFixed(1)}px`);
    else element.style.removeProperty(`--space-light-room-${side}`);
  }
}

export function watchLightRoom(element: HTMLElement): () => void {
  const mark = element.parentElement;
  if (!mark || typeof ResizeObserver === "undefined") return () => {};
  const observer = new ResizeObserver(() => measureRoom(element));
  observer.observe(mark);
  for (const axis of ["overflowX", "overflowY"] as const) {
    const clip = clipOf(mark, axis);
    if (clip) observer.observe(clip);
  }
  measureRoom(element);
  return () => observer.disconnect();
}
