import { useEffect, useRef } from "react";
import { useReducedMotionConfig } from "motion/react";
import { DictationLine } from "@/features/chat/lib/dictationLine";
import { MOTION } from "@/lib/motion/tokens";
import { startPresentedFrames, startVisiblePoll } from "@/lib/dom/visiblePoll";

const BAR = 2;
const PITCH = 4;
const REACH = 0.6;
const FADE_PX = 32;

export function RecordingLine({ readLevel, busy }: { readLevel: () => number; busy: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const line = useRef(new DictationLine());
  const isBusy = useRef(busy);
  const reduced = useReducedMotionConfig() === true;

  useEffect(() => {
    isBusy.current = busy;
  }, [busy]);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    let last = performance.now();
    let busySince: number | undefined;
    const paint = (now: number) => {
      const dt = Math.min(50, now - last);
      last = now;
      busySince = isBusy.current ? (busySince ?? now) : undefined;
      if (busySince === undefined) line.current.feed(readLevel(), dt);
      draw(el, line.current, {
        now,
        busySince,
        still: reduced
      });
    };
    if (reduced) {
      return startVisiblePoll({ run: () => paint(performance.now()), everyMs: 1_000 });
    }
    return startPresentedFrames(paint);
  }, [readLevel, reduced]);

  return <canvas ref={canvas} className="composer-dictation__line" aria-hidden />;
}

function draw(
  el: HTMLCanvasElement,
  line: DictationLine,
  at: { now: number; busySince: number | undefined; still: boolean }
): void {
  const dpr = window.devicePixelRatio || 1;
  const width = el.clientWidth;
  const height = el.clientHeight;
  if (width === 0 || height === 0) return;
  if (el.width !== Math.round(width * dpr) || el.height !== Math.round(height * dpr)) {
    el.width = Math.round(width * dpr);
    el.height = Math.round(height * dpr);
  }
  const g = el.getContext("2d");
  if (!g) return;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, width, height);
  g.fillStyle = getComputedStyle(el).color;

  const busy = at.busySince !== undefined;
  const since = at.now - (at.busySince ?? at.now);
  const settled = at.still ? 1 : Math.min(1, since / (MOTION.base * 1000));
  const ease = busy ? 1 - (1 - settled) ** 3 : 0;
  const period = MOTION.shimmer * 1000;
  const band =
    busy && settled >= 1 && !at.still ? ((since % period) / period) * (width + 80) - 40 : undefined;
  const offset = busy || at.still ? 0 : line.phase;
  const tallest = height * REACH;
  const middle = height / 2;
  const count = Math.ceil(width / PITCH) + 2;
  for (let index = 0; index < count; index += 1) {
    const level =
      (index === 0 ? line.live : line.bars[line.bars.length - index]) ?? (busy ? 0 : undefined);
    if (level === undefined) break;
    const x = width - BAR - PITCH * (index + offset);
    if (x < -BAR) break;
    const full = Math.max(BAR, level * tallest);
    const barHeight = full + (BAR - full) * ease;
    let alpha = busy ? 1 - 0.55 * ease : 1;
    if (band !== undefined) alpha = 0.45 + 0.55 * Math.exp(-(((x - band) / 26) ** 2));
    g.globalAlpha = alpha;
    g.beginPath();
    g.roundRect(x, middle - barHeight / 2, BAR, barHeight, BAR / 2);
    g.fill();
  }
  g.globalAlpha = 1;
  g.globalCompositeOperation = "destination-in";
  const fade = g.createLinearGradient(0, 0, width, 0);
  fade.addColorStop(0, "rgba(0,0,0,0)");
  fade.addColorStop(Math.min(0.5, FADE_PX / width), "rgba(0,0,0,1)");
  fade.addColorStop(1, "rgba(0,0,0,1)");
  g.fillStyle = fade;
  g.fillRect(0, 0, width, height);
  g.globalCompositeOperation = "source-over";
}
