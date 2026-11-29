import { useEffect, useRef } from "react";


interface Bough {
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly length: number;
  readonly bend: number;
  readonly twigs: readonly { readonly at: number; readonly side: 1 | -1; readonly length: number }[];
  readonly leaf: number;
}

interface Layer {
  readonly gap: number;
  readonly depth: number;
  readonly soften: number;
  readonly boughs: readonly Bough[];
}

interface Composition {
  readonly wide: readonly Layer[];
  readonly narrow: readonly Layer[];
}

const twig = (at: number, side: 1 | -1, length: number) => ({ at, side, length });

const CANOPY: Composition = {
    wide: [
      {
        gap: 3.5, depth: 0.55, soften: 0.006, boughs: [
          { x: 0.12, y: -0.16, angle: 0.35, length: 0.9, bend: 0.06, leaf: 0.6, twigs: [twig(0.2, 1, 0.35), twig(0.45, 1, 0.3), twig(0.7, 1, 0.22), twig(0.35, -1, 0.18)] },
          { x: 0.98, y: -0.18, angle: 2.75, length: 0.85, bend: -0.06, leaf: 0.6, twigs: [twig(0.25, -1, 0.34), twig(0.5, -1, 0.28), twig(0.72, -1, 0.2), twig(0.4, 1, 0.18)] },
        ],
      },
      {
        gap: 5, depth: 1, soften: 0.003, boughs: [
          { x: -0.08, y: -0.1, angle: 0.62, length: 0.5, bend: 0.1, leaf: 1.45, twigs: [twig(0.45, 1, 0.3)] },
          { x: 1.08, y: 0.0, angle: 2.4, length: 0.44, bend: -0.12, leaf: 1.45, twigs: [twig(0.5, -1, 0.28)] },
        ],
      },
    ],
    narrow: [
      {
        gap: 3.5, depth: 0.55, soften: 0.006, boughs: [
          { x: -0.1, y: 0.02, angle: 0.62, length: 0.8, bend: 0.07, leaf: 0.9, twigs: [twig(0.3, 1, 0.32), twig(0.58, -1, 0.24)] },
          { x: 1.1, y: 0.0, angle: 2.5, length: 0.8, bend: -0.07, leaf: 0.9, twigs: [twig(0.34, -1, 0.32), twig(0.62, 1, 0.22)] },
        ],
      },
      {
        gap: 5, depth: 1, soften: 0.004, boughs: [
          { x: 1.12, y: 0.08, angle: 2.42, length: 0.62, bend: -0.1, leaf: 1.3, twigs: [twig(0.5, -1, 0.3)] },
        ],
      },
    ],
};

const NARROW_PX = 600;
const CELL = 3;
const FRAME_MS = 1000 / 30;
const MIDDLE_GAP = 0.06;

function random(seed: number) {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

interface Leaf {
  readonly t: number;
  readonly side: 1 | -1;
  readonly size: number;
  readonly tilt: number;
  readonly phase: number;
  readonly curl: number;
}

function leavesOn(length: number, size: number, rand: () => number): Leaf[] {
  const count = Math.max(3, Math.round(length * 26));
  return Array.from({ length: count }, (_, i) => {
    const t = 0.12 + ((i + 0.5) / count) * 0.86;
    const swell = 0.75 + Math.sin(t * Math.PI) * 0.35 - t * 0.25;
    return { t, side: i % 2 ? 1 : -1, size: size * swell * (0.85 + rand() * 0.3), tilt: rand() * 0.3 - 0.15, phase: rand() * Math.PI * 2, curl: rand() < 0.5 ? -1 : 1 };
  });
}

export function LeafLight() {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const composition = CANOPY;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const scheme = matchMedia("(prefers-color-scheme: dark)");
    let ink = "";
    const readInk = () => {
      ink = getComputedStyle(host).getPropertyValue("--leaf-ink").trim();
    };
    readInk();

    let width = 0;
    let layers: readonly Layer[] = composition.wide;
    let canvases: { readonly canvas: HTMLCanvasElement; readonly ctx: CanvasRenderingContext2D; readonly solid: HTMLCanvasElement; readonly sctx: CanvasRenderingContext2D }[] = [];
    let frameId = 0;
    let visible = true;
    let last = -Infinity;
    const shapes = document.createElement("canvas");
    const sctx = shapes.getContext("2d");
    if (!sctx) return;
    const leafSets = new WeakMap<Bough, { main: Leaf[]; twigs: Leaf[][] }>();

    function clearings() {
      const origin = host!.getBoundingClientRect();
      return [...document.querySelectorAll<HTMLElement>(".light-clear")].map((el) => {
        const box = el.getBoundingClientRect();
        return {
          x: (box.left - origin.left + box.width / 2) / CELL,
          y: (box.top - origin.top + box.height / 2) / CELL,
          rx: (box.width / 2) / CELL + Math.min(10, box.width / CELL / 6),
          ry: (box.height / 2) / CELL + Math.min(10, box.height / CELL / 6),
        };
      });
    }

    function screenTile(gap: number): string {
      const line = (devicePixelRatio || 1) < 1.5 ? 1.15 : 0.85;
      const d = [-1, 0, 1].map((k) => `M${k * gap - 1} ${gap + 1}L${k * gap + gap + 1} -1`).join("");
      const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${gap}' height='${gap}'><path d='${d}' stroke='black' stroke-width='${line}'/></svg>`;
      return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
    }

    function resize() {
      width = host!.clientWidth;
      const cols = Math.ceil(width / CELL);
      const rows = Math.ceil(host!.clientHeight / CELL);
      shapes.width = cols;
      shapes.height = rows;
      layers = width < NARROW_PX ? composition.narrow : composition.wide;
      canvases = layers.flatMap((layer) => {
        const canvas = document.createElement("canvas");
        canvas.className = "leaf-light__layer";
        canvas.width = cols;
        canvas.height = rows;
        // the line screen as a small SVG tile: tiles repeat exactly, where a
        // repeating gradient with sub-pixel lines shifts from one raster tile to the next
        const tile = screenTile(layer.gap);
        canvas.style.maskImage = tile;
        canvas.style.webkitMaskImage = tile;
        canvas.style.maskSize = canvas.style.webkitMaskSize = `${layer.gap}px ${layer.gap}px`;
        const ctx = canvas.getContext("2d");
        const solid = document.createElement("canvas");
        solid.width = cols;
        solid.height = rows;
        const solidCtx = solid.getContext("2d");
        return ctx && solidCtx ? [{ canvas, ctx, solid, sctx: solidCtx }] : [];
      });
      host!.replaceChildren(...canvases.map((layer) => layer.canvas));
      const rand = random(7);
      for (const layer of layers)
        for (const bough of layer.boughs)
          leafSets.set(bough, { main: leavesOn(bough.length, bough.leaf, rand), twigs: bough.twigs.map((t) => leavesOn(bough.length * t.length, bough.leaf * 0.85, rand)) });
    }

    function blade(path: Path2D, x: number, y: number, heading: number, length: number, curl: number) {
      const w = length * 0.3;
      const m = new DOMMatrix().translate(x, y).rotate((heading * 180) / Math.PI);
      const leaf = new Path2D();
      leaf.moveTo(0, 0);
      leaf.bezierCurveTo(length * 0.25, -w * 1.25 + curl * w * 0.2, length * 0.7, -w * 0.9 + curl * w * 0.3, length, curl * w * 0.25);
      leaf.bezierCurveTo(length * 0.7, w * 0.9 + curl * w * 0.3, length * 0.25, w * 1.25 + curl * w * 0.2, 0, 0);
      path.addPath(leaf, m);
    }

    function stem(path: Path2D, x0: number, y0: number, angle: number, length: number, bend: number, thick: number, leaves: Leaf[], unit: number, time: number) {
      const at = (u: number): [number, number] => {
        const bow = Math.sin(u * Math.PI) * length * bend;
        return [x0 + Math.cos(angle) * length * u - Math.sin(angle) * bow, y0 + Math.sin(angle) * length * u + Math.cos(angle) * bow];
      };
      const heading = (u: number) => {
        const [ax, ay] = at(Math.max(0, u - 0.01));
        const [bx, by] = at(Math.min(1, u + 0.01));
        return Math.atan2(by - ay, bx - ax);
      };
      const segments = 18;
      for (let i = 0; i < segments; i++) {
        const [ax, ay] = at(i / segments);
        const [bx, by] = at((i + 1) / segments);
        sctx!.lineWidth = Math.max(0.6, thick * (1 - (i / segments) * 0.8));
        sctx!.beginPath();
        sctx!.moveTo(ax, ay);
        sctx!.lineTo(bx, by);
        sctx!.stroke();
      }
      for (const leaf of leaves) {
        const flutter = still ? 0 : Math.sin(time * 0.0016 + leaf.phase) * 0.09;
        const [px, py] = at(leaf.t);
        blade(path, px, py, heading(leaf.t) + leaf.side * (0.78 + leaf.tilt) + flutter, unit * leaf.size * 0.12, leaf.curl * leaf.side);
      }
      return { at, heading };
    }

    function drawLayer(layer: Layer, target: (typeof canvases)[number], time: number, clear: ReturnType<typeof clearings>) {
      const ctx = target.ctx;
      const cols = shapes.width;
      const rows = shapes.height;
      const unit = Math.min(cols, rows) * (width < NARROW_PX ? 1.15 : 1);
      sctx!.clearRect(0, 0, cols, rows);
      sctx!.fillStyle = "#000";
      sctx!.strokeStyle = "#000";
      sctx!.lineCap = "round";
      const blades = new Path2D();
      for (const bough of layer.boughs) {
        const set = leafSets.get(bough);
        if (!set) continue;
        const sway = still ? 0 : Math.sin(time * 0.00035 + bough.x * 5) * 0.04 + Math.sin(time * 0.0011 + bough.y * 7) * 0.01;
        const angle = bough.angle + sway;
        const x0 = bough.x * cols;
        const reach = Math.cos(angle);
        const edge = bough.x < 0.5 ? cols * (0.5 - MIDDLE_GAP) : cols * (0.5 + MIDDLE_GAP);
        const room = bough.x < 0.5 ? (reach > 0 ? (edge - x0) / reach : Infinity) : reach < 0 ? (edge - x0) / reach : Infinity;
        const full = bough.length * unit * 1.6;
        const length = Math.max(0, Math.min(full, room * 0.92));
        if (length < unit * 0.05) continue;
        const kept = length / full;
        const along = (t: number) => t / kept;
        const leaves = set.main.filter((leaf) => leaf.t <= kept).map((leaf) => ({ ...leaf, t: along(leaf.t) }));
        const main = stem(blades, x0, bough.y * rows, angle, length, bough.bend, unit * 0.011, leaves, unit, time);
        bough.twigs.forEach((t, i) => {
          if (t.at > kept * 0.92) return;
          const [tx, ty] = main.at(along(t.at));
          stem(blades, tx, ty, main.heading(along(t.at)) + t.side * 0.62 + sway * 0.6, full * t.length, bough.bend * 0.6, unit * 0.006, set.twigs[i] ?? [], unit, time);
        });
      }
      sctx!.fill(blades);
      ctx.globalCompositeOperation = "source-over";
      ctx.clearRect(0, 0, cols, rows);
      ctx.filter = `blur(${Math.max(0.6, unit * layer.soften)}px)`;
      ctx.drawImage(shapes, 0, 0);
      ctx.filter = "none";
      target.sctx.clearRect(0, 0, cols, rows);
      target.sctx.drawImage(ctx.canvas, 0, 0);
      ctx.globalCompositeOperation = "source-in";
      ctx.fillStyle = ink;
      ctx.fillRect(0, 0, cols, rows);
      ctx.globalCompositeOperation = "destination-in";
      const fade = ctx.createLinearGradient(0, 0, 0, rows);
      fade.addColorStop(0, `rgba(0,0,0,${layer.depth})`);
      fade.addColorStop(0.62, `rgba(0,0,0,${layer.depth})`);
      fade.addColorStop(0.97, "rgba(0,0,0,0)");
      ctx.fillStyle = fade;
      ctx.fillRect(0, 0, cols, rows);
      ctx.globalCompositeOperation = "destination-out";
      for (const c of clear) {
        ctx.save();
        ctx.translate(c.x, c.y);
        ctx.scale(c.rx, c.ry);
        const falloff = ctx.createRadialGradient(0, 0, 0, 0, 0, 1.45);
        falloff.addColorStop(0, "rgba(0,0,0,.82)");
        falloff.addColorStop(0.62, "rgba(0,0,0,.7)");
        falloff.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = falloff;
        ctx.fillRect(-1.5, -1.5, 3, 3);
        ctx.restore();
      }
      ctx.globalCompositeOperation = "source-over";
    }

    function draw(time: number) {
      const clear = clearings();
      layers.forEach((layer, i) => {
        const target = canvases[i];
        if (target) drawLayer(layer, target, time, clear);
      });
      canvases.forEach((behind, i) => {
        behind.ctx.globalCompositeOperation = "destination-out";
        for (const near of canvases.slice(i + 1)) behind.ctx.drawImage(near.solid, 0, 0);
        behind.ctx.globalCompositeOperation = "source-over";
      });
    }

    function frame(time: number) {
      if (!visible) return;
      if (time - last >= FRAME_MS) {
        last = time;
        draw(time);
      }
      frameId = requestAnimationFrame(frame);
    }

    const onResize = () => {
      resize();
      draw(performance.now());
    };
    const onScheme = () => {
      readInk();
      draw(performance.now());
    };
    resize();
    draw(performance.now());
    addEventListener("resize", onResize);
    scheme.addEventListener("change", onScheme);
    const seen = new IntersectionObserver(([entry]) => {
      const was = visible;
      visible = entry?.isIntersecting ?? true;
      if (visible && !was && !still) frameId = requestAnimationFrame(frame);
    });
    seen.observe(host);
    if (!still) frameId = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(frameId);
      seen.disconnect();
      removeEventListener("resize", onResize);
      scheme.removeEventListener("change", onScheme);
    };
  }, []);

  return <div ref={hostRef} className="leaf-light" aria-hidden="true" />;
}
