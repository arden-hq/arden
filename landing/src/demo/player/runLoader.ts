import { DEMO_BASE } from "../data";


type Motion = "drip" | "click" | "wave";
export type Work = "model" | "tool";

const STRIPS: Record<Motion, { frames: number; durationMs: number; rest: number }> = {
  drip: { frames: 108, durationMs: 3600, rest: 65 },
  click: { frames: 33, durationMs: 1100, rest: 26 },
  wave: { frames: 144, durationMs: 2400, rest: 0 },
};
const CHANNEL_LAGS_MS = [0, 66, 132] as const;
const CHANNEL_LAG_MS = 132;
const FLIP_MS = 600;
const TOOL_WAVE_AFTER_MS = 6000;
const TOOL_TURN_MS = 8000;

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const SHAPES: Record<Motion, { leave: readonly [number, number]; entry: number; turn: (progress: number) => number }> = {
  drip: { leave: [0.35, 0.87], entry: 0.5, turn: (p) => p * 120 },
  click: { leave: [0.6, 0.98], entry: 0.6, turn: (p) => easeInOut(Math.min(1, p / 0.55)) * 60 },
  wave: { leave: [0, 1], entry: 0, turn: () => 0 },
};

function dotLoader(motion: Motion, phase: number): HTMLSpanElement {
  const strip = STRIPS[motion];
  const el = document.createElement("span");
  el.className = "dot-loader dot-loader--motion";
  el.setAttribute("aria-hidden", "true");
  el.style.cssText = [
    "--dot-loader-size:20px",
    `--dot-loader-frames:${strip.frames}`,
    `--dot-loader-duration:${strip.durationMs}ms`,
    `--dot-loader-rest:${strip.rest}`,
    `--dot-loader-start:${-phase * strip.durationMs}ms`,
    `--dot-loader-strip:url("${DEMO_BASE}/dot-loader/${motion}-20.png")`,
  ].join(";");
  for (const lag of CHANNEL_LAGS_MS) {
    const layer = document.createElement("span");
    layer.className = "dot-loader__layer";
    layer.style.cssText = `--dot-loader-delay:${lag - CHANNEL_LAG_MS}ms;--dot-loader-scale:1`;
    const stripEl = document.createElement("span");
    stripEl.className = "dot-loader__strip";
    layer.append(stripEl);
    el.append(layer);
  }
  return el;
}

export function workOf(scope: ParentNode): Work | undefined {
  const row = scope.querySelector(".board-live-row");
  if (!row) return undefined;
  const label = (row.getAttribute("aria-label") ?? row.textContent ?? "").trim();
  return /^(Replying|Thinking|Working)\b/.test(label) ? "model" : "tool";
}

export class RunLoader {
  private host: HTMLSpanElement | undefined;
  private shown: { motion: Motion; turn: number } = { motion: "click", turn: 0 };
  private work: Work | undefined;
  private toolMotion: Motion = "click";
  private timers: ReturnType<typeof setTimeout>[] = [];
  private toolTimers: ReturnType<typeof setTimeout>[] = [];

  place(root: ParentNode, work: Work | undefined): void {
    const slot = root.querySelector(".board-live-row .run-dot-loader");
    if (!slot || work === undefined) return this.drop();
    if (slot !== this.host) {
      if (!this.host) this.mount(work);
      if (this.host) slot.replaceWith(this.host);
    }
    this.setWork(work);
  }

  owns(node: Node): boolean {
    return node === this.host;
  }

  drop(): void {
    this.clear(this.timers);
    this.clear(this.toolTimers);
    this.host = undefined;
    this.work = undefined;
  }

  private mount(work: Work): void {
    this.work = work;
    this.toolMotion = "click";
    this.host = document.createElement("span");
    this.host.className = "run-dot-loader";
    this.shown = { motion: this.motion(), turn: 0 };
    this.host.append(dotLoader(this.shown.motion, 0));
  }

  private motion(): Motion {
    return this.work === "model" ? "drip" : this.toolMotion;
  }

  private setWork(work: Work): void {
    if (work === this.work) return;
    this.work = work;
    this.clear(this.toolTimers);
    this.toolMotion = "click";
    if (work === "tool")
      this.toolTimers.push(
        setTimeout(() => {
          this.toolMotion = "wave";
          this.sync();
          this.toolTimers.push(
            setInterval(() => {
              this.toolMotion = this.toolMotion === "wave" ? "click" : "wave";
              this.sync();
            }, TOOL_TURN_MS),
          );
        }, TOOL_WAVE_AFTER_MS),
      );
    this.sync();
  }

  private progress(): number | undefined {
    const strips = this.host?.querySelectorAll(".dot-loader__strip");
    const progress = strips?.[strips.length - 1]?.getAnimations()[0]?.effect?.getComputedTiming().progress;
    return progress ?? undefined;
  }

  private sync(): void {
    if (!this.host) return;
    this.clear(this.timers);
    if (this.shown.motion === this.motion()) return;
    const attempt = () => {
      const host = this.host;
      if (!host) return;
      const shape = SHAPES[this.shown.motion];
      const duration = STRIPS[this.shown.motion].durationMs;
      const p = this.progress();
      const [lo, hi] = shape.leave;
      if (p !== undefined && !(p >= lo && p + CHANNEL_LAG_MS / duration <= hi)) {
        this.timers.push(setTimeout(attempt, ((lo - p + 1) % 1) * duration + 16));
        return;
      }
      const want = this.motion();
      if (want === this.shown.motion) return;
      const next = SHAPES[want];
      const at = this.shown.turn + shape.turn(p ?? 0);
      this.shown = { motion: want, turn: ((((at - next.turn(next.entry)) % 60) + 60) % 60) };
      host.style.rotate = `${this.shown.turn}deg`;
      host.replaceChildren(dotLoader(want, next.entry));
    };
    this.timers.push(setTimeout(attempt, this.motion() === "drip" ? FLIP_MS : 0));
  }

  private clear(timers: ReturnType<typeof setTimeout>[]): void {
    for (const timer of timers) {
      clearTimeout(timer);
      clearInterval(timer);
    }
    timers.length = 0;
  }
}
