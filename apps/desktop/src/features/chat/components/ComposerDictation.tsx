import clsx from "clsx";
import { useRef, useState } from "react";
import { useReducedMotionConfig } from "motion/react";
import Mic01Icon from "@hugeicons/core-free-icons/Mic01Icon";
import { Icon, RotateCcw } from "@/components/icons";
import { ComposerDictationBar } from "@/components/layout/ComposerLayout";
import { Button } from "@/components/ui/Button";
import type { Dictation, DictationState } from "@/features/chat/hooks/useDictation";
import { MOTION } from "@/lib/motion/tokens";
import { usePresentedPaint } from "@/lib/react/useFrames";
import { useLatest } from "@/lib/react/useLatest";
import { useVisibilityPoll } from "@/lib/react/useVisibilityPoll";
import { shortcutCaps } from "@/lib/shell/shortcuts";
import { ICON } from "@/lib/theme/icons";

const BLOCKED_TITLES = {
  denied: "macOS blocks the microphone. Turn it on in Settings → Permissions.",
  unavailable: "Arden could not open the microphone. Press to try again.",
  speechDenied:
    "macOS blocks speech recognition. Turn it on in System Settings → Privacy & Security.",
  noSpeechModel: "This Mac has no speech model for your language."
} as const;

type BlockedTitle = (typeof BLOCKED_TITLES)[keyof typeof BLOCKED_TITLES];

function micTitle(state: DictationState): string {
  if (state.kind === "blocked") {
    const title: BlockedTitle = BLOCKED_TITLES[state.reason];
    return title;
  }
  if (state.kind === "failed")
    return "Could not turn the recording into text. Press to try again, or press Esc to drop it.";
  return "Dictate";
}

export function ComposerDictation({ dictation }: { dictation: Dictation }): React.JSX.Element {
  const { state } = dictation;
  const active = state.kind === "recording" || state.kind === "transcribing";
  const micHasShortcut =
    state.kind === "idle" ||
    state.kind === "starting" ||
    state.kind === "recording" ||
    state.kind === "transcribing";
  const told = (state.kind === "failed" || state.kind === "blocked") && state.told;
  let barLabel = "Recording";
  if (state.kind === "transcribing") {
    barLabel = dictation.preparing ? "Getting speech ready" : "Transcribing";
  }
  return (
    <>
      <Button
        iconOnly
        shape="circle"
        className={clsx(
          "composer-tool-button composer-toolbar-control",
          state.kind === "blocked" &&
            (state.reason === "denied" || state.reason === "speechDenied") &&
            "opacity-[var(--opacity-disabled)]"
        )}
        aria-label={state.kind === "failed" ? "Try the recording again" : "Dictate"}
        aria-busy={state.kind === "starting" || undefined}
        title={micTitle(state)}
        shortcut={micHasShortcut ? shortcutCaps("dictate") : undefined}
        tooltipOpen={told}
        onClick={dictation.press}
      >
        {state.kind === "failed" ? (
          <RotateCcw size={ICON.LG} />
        ) : (
          <Icon icon={Mic01Icon} size={ICON.LG} />
        )}
      </Button>
      <ComposerDictationBar
        shown={active}
        busy={state.kind === "transcribing"}
        label={barLabel}
        stamp={<Elapsed state={state} />}
        onCancel={dictation.cancel}
        onStop={dictation.press}
      >
        <RecordingLine readLevel={dictation.readLevel} busy={state.kind === "transcribing"} />
      </ComposerDictationBar>
    </>
  );
}

function Elapsed({ state }: { state: DictationState }) {
  const startedAt = state.kind === "recording" ? state.startedAt : undefined;
  const [seconds, setSeconds] = useState(0);
  useVisibilityPoll(
    () => {
      if (startedAt !== undefined) setSeconds(Math.floor((performance.now() - startedAt) / 1000));
    },
    startedAt === undefined ? null : 250,
    { runNow: false, restartOn: [startedAt] }
  );
  const shown = state.kind === "transcribing" ? Math.floor(state.clip.durationMs / 1000) : seconds;
  return <>{`${Math.floor(shown / 60)}:${String(shown % 60).padStart(2, "0")}`}</>;
}

class DictationLine {
  readonly bars: number[] = [];
  live = 0;
  phase = 0;
  private sum = 0;
  private spent = 0;

  feed(rms: number, dtMs: number): void {
    const level = Math.min(1, Math.max(0, (rms - 0.006) / (0.16 - 0.006))) ** 0.6;
    const tau = level > this.live ? 35 : 140;
    this.live += (level - this.live) * (1 - Math.exp(-dtMs / tau));
    this.sum += level * dtMs;
    this.spent += dtMs;
    this.phase += dtMs / 90;
    while (this.phase >= 1) {
      this.bars.push(this.spent > 0 ? this.sum / this.spent : this.live);
      this.sum = 0;
      this.spent = 0;
      this.phase -= 1;
    }
    if (this.bars.length > 400) this.bars.splice(0, this.bars.length - 400);
  }
}

function RecordingLine({ readLevel, busy }: { readLevel: () => number; busy: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const line = useRef(new DictationLine());
  const isBusy = useLatest(busy);
  const reduced = useReducedMotionConfig() === true;

  usePresentedPaint(
    () => {
      const el = canvas.current;
      if (!el) return null;
      let last = performance.now();
      let busySince: number | undefined;
      return (now: number) => {
        const dt = Math.min(50, now - last);
        last = now;
        busySince = isBusy.current ? (busySince ?? now) : undefined;
        if (busySince === undefined) line.current.feed(readLevel(), dt);
        const dpr = window.devicePixelRatio || 1;
        const { clientWidth: width, clientHeight: height } = el;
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
        const isStillBusy = busySince !== undefined;
        const since = now - (busySince ?? now);
        const settled = reduced ? 1 : Math.min(1, since / (MOTION.base * 1000));
        const ease = isStillBusy ? 1 - (1 - settled) ** 3 : 0;
        const period = MOTION.shimmer * 1000;
        const band =
          isStillBusy && settled >= 1 && !reduced
            ? ((since % period) / period) * (width + 80) - 40
            : undefined;
        const offset = isStillBusy || reduced ? 0 : line.current.phase;
        const count = Math.ceil(width / 4) + 2;
        for (let index = 0; index < count; index += 1) {
          const level =
            (index === 0
              ? line.current.live
              : line.current.bars[line.current.bars.length - index]) ??
            (isStillBusy ? 0 : undefined);
          if (level === undefined) break;
          const x = width - 2 - 4 * (index + offset);
          if (x < -2) break;
          const full = Math.max(2, level * height * 0.6);
          const barHeight = full + (2 - full) * ease;
          let alpha = isStillBusy ? 1 - 0.55 * ease : 1;
          if (band !== undefined) alpha = 0.45 + 0.55 * Math.exp(-(((x - band) / 26) ** 2));
          g.globalAlpha = alpha;
          g.beginPath();
          g.roundRect(x, height / 2 - barHeight / 2, 2, barHeight, 1);
          g.fill();
        }
        g.globalAlpha = 1;
        g.globalCompositeOperation = "destination-in";
        const fade = g.createLinearGradient(0, 0, width, 0);
        fade.addColorStop(0, "transparent");
        fade.addColorStop(Math.min(0.5, 32 / width), "black");
        fade.addColorStop(1, "black");
        g.fillStyle = fade;
        g.fillRect(0, 0, width, height);
        g.globalCompositeOperation = "source-over";
      };
    },
    { everyMs: reduced ? 1_000 : null, restartOn: [readLevel, reduced] }
  );

  return <canvas ref={canvas} aria-hidden />;
}
