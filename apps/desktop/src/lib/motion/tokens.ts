const PEEK_ENTRY_EASING = [0.3, 0.31, 0.13, 1] as const;
const SHEET_ENTRY_EASING = [0.31, 0.6, 0.01, 1] as const;
export const SPRING_LAYOUT = { type: "spring", stiffness: 380, damping: 34, mass: 1 } as const;
export const SPRING_DISCLOSURE = { type: "spring", duration: 0.16, bounce: 0 } as const;
/**
 * The notch body's two springs, boring.notch's own (`ContentView.swift`): it opens on
 * `spring(response: 0.42, dampingFraction: 0.8)` and closes on
 * `spring(response: 0.45, dampingFraction: 1.0)`. SwiftUI's response is the period of the
 * undamped spring and its damping fraction is the damping ratio, so for mass 1:
 * stiffness = (2π / response)², damping = 4π × ratio / response.
 * Open: (2π / 0.42)² = 223.8, 4π × 0.8 / 0.42 = 23.94.
 * Close: (2π / 0.45)² = 194.96, 4π × 1.0 / 0.45 = 27.93 (critically damped, no overshoot).
 */
export const SPRING_NOTCH_OPEN = {
  type: "spring",
  stiffness: 223.8,
  damping: 23.94,
  mass: 1
} as const;
export const SPRING_NOTCH_CLOSE = {
  type: "spring",
  stiffness: 194.96,
  damping: 27.93,
  mass: 1
} as const;
export const SPRING_BUMP = { type: "spring", duration: 0.42, bounce: 0.5 } as const;
export const SPRING_SCROLL_RIVER = { damping: 0.65, stiffness: 0.06, mass: 1.1 } as const;

const EASE = {
  out: [0.22, 1, 0.36, 1],
  snap: [0.32, 0.72, 0, 1],
  move: [0.45, 0, 0.55, 1]
} as const;
export const EASE_OUT = EASE.out;
export const EASE_SNAP = EASE.snap;
export const EASE_MOVE = EASE.move;
export const EASE_DECELERATE = [0.05, 0.7, 0.1, 1] as const;
const EASE_ROUTE = [0.25, 0.1, 0.25, 1] as const;
const EASE_TEXT_SWAP = [0, 0, 0.58, 1] as const;

export const MOTION = {
  fast: 0.06,
  snap: 0.12,
  base: 0.2,
  sheet: 0.3,
  slow: 0.45,
  reduced: 0.001,
  instant: 0.01,
  toolCallCadence: 1.6,
  skeletonPulse: 1,
  ambientCrossfade: 0.9,
  shimmer: 1.8,
  shimmerCadence: 4,
  shimmerStart: 0.6,
  spinner: 0.7,
  ringTurn: 2.4,
  recordSpin: 3,
  liveBreath: 1.4,
  holdArm: 0.65,
  tooltipDelay: 0.5,
  copyFeedback: 0.9,
  toastLifetime: 7,
  tourEndRing: 1.2
} as const;

export const HOLD = {
  beat: 0.12,
  reveal: 0.5,
  aim: 0.15,
  grace: 0.3,
  loaderMin: 0.18,
  tourDelay: 0.08,
  acknowledge: 0.42,
  previewWait: 0.26
} as const;

export const DISTANCE = {
  subtle: 2,
  entry: 6,
  popover: 5,
  contentSwap: 8,
  traceRow: 4,
  deckAction: 32,
  deckDrop: 4,
  peekEnter: 16,
  peekExit: 12,
  sheetEnter: 24,
  sheetExit: 28,
  sidebarHide: 48,
  dissolve: 4,
  textSwap: 4,
  drift: 6
} as const;

export const BLUR = {
  streamingText: 1,
  subtle: 2,
  entry: 3,
  contentSwap: 2,
  textSwap: 3,
  traceRow: 2,
  title: 1.4,
  dissolve: 2,
  furniture: 1,
  iconSwap: 2,
  counter: 2,
  skeleton: 2,
  drift: 4,
  surfaceExit: 4
} as const;

export const SCALE = {
  iconSwapStart: 0.25,
  sidebarCard: 0.96
} as const;

/**
 * The notch's choreography, in seconds: the approved demo's own numbers
 * (research/aside/notch-demo). `flight` is a mark growing into the tile, `land` the tile
 * shrinking back onto its row; `leave` and `arrive` are the card's words going and coming,
 * one `step` (or `rowStep`, for list rows) apart; `swapOut` and `swapIn` cross-fade the card
 * between the short card and the chat.
 */
export const NOTCH = {
  flight: 0.44,
  land: 0.42,
  leave: 0.12,
  arrive: 0.28,
  step: 0.045,
  rowStep: 0.04,
  swapOut: 0.09,
  swapIn: 0.2,
  message: 0.22,
  bar: 1.9,
  glow: 1.6,
  shake: 0.42
} as const;

export const STAGGER = {
  row: 0.03,
  counterCharacter: 0.032
} as const;

type CubicBezier = readonly [number, number, number, number];

export function cubicBezierCss([x1, y1, x2, y2]: CubicBezier): string {
  return `cubic-bezier(${x1}, ${y1}, ${x2}, ${y2})`;
}

const kebab = (key: string): string =>
  key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
const milliseconds = (seconds: number): string => `${Math.round(seconds * 1000)}ms`;
const entries = <V>(
  prefix: string,
  table: Readonly<Record<string, V>>,
  format: (value: V) => string
) =>
  Object.entries(table).map(([key, value]) => [`${prefix}${kebab(key)}`, format(value)] as const);

export const MOTION_CSS_VARIABLES: Readonly<Record<string, string>> = Object.fromEntries([
  ...entries("--motion-", MOTION, milliseconds),
  ...entries("--motion-hold-", HOLD, milliseconds),
  ...entries("--motion-distance-", DISTANCE, (px) => `${px}px`),
  ...entries("--motion-blur-", BLUR, (px) => `${px}px`),
  ...entries("--motion-stagger-", STAGGER, milliseconds),
  ...entries("--motion-notch-", NOTCH, milliseconds),
  ...entries("--motion-scale-", SCALE, String),
  ["--smooth-out", cubicBezierCss(EASE.out)],
  ["--ease-snap", cubicBezierCss(EASE.snap)],
  ["--ease-move", cubicBezierCss(EASE.move)],
  ["--ease-route", cubicBezierCss(EASE_ROUTE)],
  ["--motion-decelerate-ease", cubicBezierCss(EASE_DECELERATE)],
  ["--motion-text-swap-ease", cubicBezierCss(EASE_TEXT_SWAP)]
]);

export const TEXT_SWAP_ENTER = {
  opacity: 0,
  y: DISTANCE.textSwap,
  filter: `blur(${BLUR.textSwap}px)`
} as const;
export const TEXT_SWAP_EXIT = {
  opacity: 0,
  y: -DISTANCE.textSwap,
  filter: `blur(${BLUR.textSwap}px)`
} as const;
export const TEXT_SWAP_TRANSITION = { duration: MOTION.sheet, ease: EASE_TEXT_SWAP } as const;
export const DRIFT_TRANSITION = { duration: MOTION.slow, ease: EASE_MOVE } as const;
export const TEXT_BLOCK_ENTER = { opacity: 0, filter: `blur(${BLUR.textSwap}px)` } as const;

export const POPOVER_ENTER_TRANSITION = {
  duration: MOTION.base,
  ease: EASE_OUT
} as const;
export const PEEK_ENTER_TRANSITION = {
  duration: MOTION.sheet,
  ease: PEEK_ENTRY_EASING
} as const;
export const SHEET_ENTER_TRANSITION = {
  duration: MOTION.sheet,
  ease: SHEET_ENTRY_EASING
} as const;

export const EXIT_FAST = { duration: MOTION.snap, ease: EASE_OUT } as const;

export const SIDEBAR_TRANSITION = {
  duration: MOTION.sheet,
  ease: EASE_SNAP
} as const;

export const RISE_IN = {
  opacity: 0,
  y: DISTANCE.entry,
  filter: `blur(${BLUR.entry}px)`
} as const;
export const RISE_SETTLED = { opacity: 1, y: 0, filter: "blur(0px)" } as const;
export const REDUCED_SETTLED = {
  opacity: [null, 1],
  y: [0, 0],
  scale: [1, 1],
  filter: "none",
  transitionEnd: { filter: "none" }
};
export const DISSOLVE_OUT = {
  opacity: 0,
  scale: 0.97,
  filter: `blur(${BLUR.entry}px)`
} as const;
export const POSE_PORTALED_POPOVER_IN = {
  opacity: 0,
  y: DISTANCE.popover,
  scale: 0.985,
  filter: `blur(${BLUR.subtle}px)`
} as const;
export const POSE_PORTALED_POPOVER_VISIBLE = {
  opacity: 1,
  y: 0,
  scale: 1,
  filter: "blur(0px)",
  transitionEnd: { filter: "none" }
} as const;
export const POSE_PORTALED_POPOVER_OUT = {
  opacity: 0,
  y: DISTANCE.popover,
  scale: 0.985,
  filter: `blur(${BLUR.subtle}px)`
} as const;
export const POSE_TOOLTIP_HIDDEN = {
  opacity: 0,
  filter: `blur(${BLUR.subtle}px)`
} as const;
export const POSE_TOOLTIP_VISIBLE = {
  opacity: 1,
  filter: "blur(0px)",
  transitionEnd: { filter: "none" }
} as const;
export const ROW_EXIT = {
  opacity: 0,
  scale: 0.96,
  filter: `blur(${BLUR.surfaceExit}px)`
} as const;

export const POSE_PEEK_IN = {
  opacity: 0,
  x: DISTANCE.peekEnter
} as const;
export const POSE_PEEK_VISIBLE = {
  opacity: 1,
  x: 0
} as const;
export const POSE_PEEK_OUT = {
  opacity: 0,
  x: DISTANCE.peekExit
} as const;

export const POSE_SHEET_IN = {
  opacity: 0,
  y: DISTANCE.sheetEnter
} as const;
export const POSE_SHEET_VISIBLE = { opacity: 1, y: 0 } as const;
export const POSE_SHEET_OUT = {
  opacity: 0,
  y: DISTANCE.sheetExit
} as const;

export const CONTENT_SWAP_VARIANTS = {
  enter: (_direction: number) => ({ opacity: 0 }),
  center: { opacity: 1 },
  exit: (_direction: number) => ({ opacity: 0 })
} as const;

export const ROUTE_FADE_TRANSITION = { duration: MOTION.base, ease: EASE_ROUTE } as const;
export const LOADER_EXIT_TRANSITION = { duration: MOTION.snap, ease: EASE_ROUTE } as const;
export const FURNITURE_TRANSITION = { duration: MOTION.sheet, ease: EASE_OUT } as const;
export const PEEK_EXIT_TRANSITION = { duration: MOTION.snap, ease: EASE_OUT } as const;
export const SHEET_EXIT_TRANSITION = { duration: MOTION.snap, ease: EASE_OUT } as const;

export type SheetMotionResult =
  | { pose: { opacity: number }; transition: { duration: 0.001 } }
  | {
      pose: { readonly opacity: 1; readonly y: 0 };
      transition: { readonly duration: 0.3; readonly ease: readonly [0.31, 0.6, 0.01, 1] };
    }
  | {
      pose: { readonly opacity: 0; readonly y: 28 };
      transition: { readonly duration: 0.12; readonly ease: readonly [0.22, 1, 0.36, 1] };
    };

export function sheetMotion({
  open,
  reducedMotion
}: {
  open: boolean;
  reducedMotion: boolean;
}): SheetMotionResult {
  if (reducedMotion)
    return { pose: { opacity: open ? 1 : 0 }, transition: { duration: MOTION.reduced } };
  return open
    ? { pose: POSE_SHEET_VISIBLE, transition: SHEET_ENTER_TRANSITION }
    : { pose: POSE_SHEET_OUT, transition: SHEET_EXIT_TRANSITION };
}

export function modalOriginTransform(
  origin: { x: number; y: number } | null
): { x: number; y: number } | null {
  if (!origin) return null;
  const cx = window.innerWidth / 2;
  const cy = window.innerHeight / 2;
  const dx = origin.x - cx;
  const dy = origin.y - cy;
  const MAX = 64;
  const clamp = (v: number) => Math.sign(v) * Math.min(Math.abs(v) * 0.18, MAX);
  return { x: clamp(dx), y: clamp(dy) };
}
