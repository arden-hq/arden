interface Point {
  x: number;
  y: number;
}

interface Frame {
  width: number;
  height: number;
}

interface Spring {
  value: number;
  target: number;
  velocity: number;
  force: number;
  response: number;
  damping: number;
  simulated: number;
  scripted: number;
}

const SUBSTEP = 1 / 240;
const BANK = 0.34;
const REST = -135;
const SCOOT = 26;

function spring(value: number, response: number, damping: number): Spring {
  return {
    value,
    target: value,
    velocity: 0,
    force: 0,
    response,
    damping,
    simulated: 0,
    scripted: 0
  };
}

function advance(sp: Spring, dt: number): void {
  const stiffness = ((2 * Math.PI) / Math.max(0.001, sp.response)) ** 2;
  const drag = 2 * Math.sqrt(stiffness) * sp.damping;
  sp.scripted += Math.max(0, dt);
  if (sp.scripted - sp.simulated > 1) sp.simulated = sp.scripted - SUBSTEP;
  while (sp.simulated < sp.scripted) {
    const half = SUBSTEP / 2;
    const velocity = sp.velocity + sp.force * half;
    sp.value += velocity * SUBSTEP;
    sp.force = -velocity * drag + (sp.target - sp.value) * stiffness;
    sp.velocity = velocity + sp.force * half;
    sp.simulated += SUBSTEP;
  }
}

function shortestTurn(from: number, to: number): number {
  let delta = (to - from) % 360;
  if (delta > 180) delta -= 360;
  if (delta < -180) delta += 360;
  return delta;
}

interface Path {
  from: Point;
  to: Point;
  c1: Point;
  c2: Point;
  response: number;
}

function planCurve(from: Point, to: Point, frame: Frame): Path {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy) || 1;
  const direction = { x: dx / distance, y: dy / distance };
  const facing = {
    x: Math.cos((REST * Math.PI) / 180),
    y: Math.sin((REST * Math.PI) / 180)
  };
  const blended = {
    x: direction.x * 0.78 + facing.x * 0.22,
    y: direction.y * 0.78 + facing.y * 0.22
  };
  const blendedLength = Math.hypot(blended.x, blended.y) || 1;
  const depart = { x: blended.x / blendedLength, y: blended.y / blendedLength };

  const shortest = Math.min(frame.width, frame.height);
  const reach = Math.min(distance * 0.4, shortest * 0.34);
  const bend = Math.min(distance * 0.2, shortest * 0.16);
  let normal = { x: -direction.y, y: direction.x };
  const midpoint = {
    x: (from.x + to.x) / 2 + normal.x * bend,
    y: (from.y + to.y) / 2 + normal.y * bend
  };
  const margin = 10;
  if (
    midpoint.x < margin ||
    midpoint.x > frame.width - margin ||
    midpoint.y < margin ||
    midpoint.y > frame.height - margin
  ) {
    normal = { x: -normal.x, y: -normal.y };
  }
  const hold = (point: Point): Point => ({
    x: Math.min(frame.width - margin, Math.max(margin, point.x)),
    y: Math.min(frame.height - margin, Math.max(margin, point.y))
  });
  return {
    from,
    to,
    c1: hold({
      x: from.x + depart.x * reach + normal.x * bend,
      y: from.y + depart.y * reach + normal.y * bend
    }),
    c2: hold({
      x: to.x - direction.x * reach * 0.7 + normal.x * bend * 0.6,
      y: to.y - direction.y * reach * 0.7 + normal.y * bend * 0.6
    }),
    response: Math.min(0.3 + distance / 1500, 0.62)
  };
}

function sample(path: Path, t: number): { point: Point; tangent: Point } {
  const u = 1 - t;
  return {
    point: {
      x:
        u * u * u * path.from.x +
        3 * u * u * t * path.c1.x +
        3 * u * t * t * path.c2.x +
        t * t * t * path.to.x,
      y:
        u * u * u * path.from.y +
        3 * u * u * t * path.c1.y +
        3 * u * t * t * path.c2.y +
        t * t * t * path.to.y
    },
    tangent: {
      x:
        3 * u * u * (path.c1.x - path.from.x) +
        6 * u * t * (path.c2.x - path.c1.x) +
        3 * t * t * (path.to.x - path.c2.x),
      y:
        3 * u * u * (path.c1.y - path.from.y) +
        6 * u * t * (path.c2.y - path.c1.y) +
        3 * t * t * (path.to.y - path.c2.y)
    }
  };
}

export interface CursorMotion {
  place: (point: Point) => void;
  moveTo: (point: Point, frame: Frame) => void;
  stop: () => void;
}

interface CursorPaint {
  point: Point;
  rotation: number;
  squash: number;
}

export function cursorTransforms({ point, rotation, squash }: CursorPaint): {
  node: string;
  glyph: string;
} {
  return {
    node: `translate3d(${point.x.toFixed(2)}px, ${point.y.toFixed(2)}px, 0)`,
    glyph: `rotate(${rotation.toFixed(2)}deg) scale(${squash.toFixed(3)}, 1)`
  };
}

export function createCursorMotion(
  paint: (state: CursorPaint) => void,
  reduced: () => boolean
): CursorMotion {
  let point: Point = { x: 0, y: 0 };
  let x = spring(0, 0.19, 0.9);
  let y = spring(0, 0.19, 0.9);
  let turn = spring(0, 0.13, 0.9);
  let squash = spring(1, 0.2, 0.85);
  let progress: Spring | null = null;
  let path: Path | null = null;
  let frame: Frame | null = null;
  let settledAt: number | null = null;
  let request: number | null = null;
  let last = 0;

  const now = () => (typeof performance === "undefined" ? Date.now() : performance.now());

  const render = (at: number) => {
    const sway =
      settledAt === null
        ? 0
        : Math.sin(((at - settledAt) / 660) * Math.PI * 2) *
          Math.sin(Math.min(1, (at - settledAt) / 1200) * Math.PI) *
          6;
    paint({ point, rotation: turn.value + sway, squash: squash.value });
  };

  const tick = (at: number) => {
    request = null;
    const dt = Math.min(0.05, Math.max(SUBSTEP, (at - last) / 1000));
    last = at;
    const before = { ...point };

    if (progress && path) {
      advance(progress, dt);
      const t = Math.min(1, Math.max(0, progress.value));
      const { point: on, tangent } = sample(path, t);
      x.target = on.x;
      y.target = on.y;
      const heading = (Math.atan2(tangent.y, tangent.x) * 180) / Math.PI;
      turn.target = turn.value + shortestTurn(turn.value, shortestTurn(0, heading - REST) * BANK);
      if (t >= 0.999 && Math.abs(progress.velocity) < 0.01) {
        progress = null;
        path = null;
        settledAt = at;
        turn.target = 0;
      }
    }
    advance(x, dt);
    advance(y, dt);
    advance(turn, dt);
    point = frame
      ? {
          x: Math.min(frame.width - 2, Math.max(-2, x.value)),
          y: Math.min(frame.height - 2, Math.max(-2, y.value))
        }
      : { x: x.value, y: y.value };
    const speed = Math.hypot(point.x - before.x, point.y - before.y) / dt;
    squash.target = Math.min(1, Math.max(0.86, 1 - speed / 6000));
    advance(squash, dt);
    render(at);

    const moving =
      progress !== null ||
      Math.abs(x.velocity) > 0.5 ||
      Math.abs(y.velocity) > 0.5 ||
      Math.abs(turn.velocity) > 0.5 ||
      (settledAt !== null && at - settledAt < 1200);
    if (settledAt !== null && at - settledAt >= 1200) settledAt = null;
    if (moving) request = requestAnimationFrame(tick);
  };

  const run = () => {
    if (request !== null) return;
    last = now();
    request = requestAnimationFrame(tick);
  };

  return {
    place(next) {
      point = { ...next };
      x = spring(next.x, 0.19, 0.9);
      y = spring(next.y, 0.19, 0.9);
      progress = null;
      path = null;
      render(now());
    },
    moveTo(next, into) {
      frame = into;
      settledAt = null;
      if (reduced()) {
        point = { ...next };
        x = spring(next.x, 0.19, 0.9);
        y = spring(next.y, 0.19, 0.9);
        progress = null;
        path = null;
        render(now());
        return;
      }
      if (Math.hypot(next.x - point.x, next.y - point.y) < SCOOT) {
        progress = null;
        path = null;
        x.target = next.x;
        y.target = next.y;
        turn.target = 0;
      } else {
        path = planCurve({ ...point }, next, into);
        progress = spring(0, path.response, 0.92);
        progress.target = 1;
      }
      run();
    },
    stop() {
      if (request !== null) cancelAnimationFrame(request);
      request = null;
    }
  };
}
