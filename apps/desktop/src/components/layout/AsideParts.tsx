import { useReducedMotionConfig } from "motion/react";
import {
  useRef,
  type ChangeEventHandler,
  type FocusEventHandler,
  type KeyboardEventHandler,
  type ReactElement,
  type ReactNode,
  type Ref
} from "react";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { Input } from "@/components/ui/Input";
import { Markdown } from "@/components/ui/Markdown";
import { Toolbar } from "@/components/ui/Toolbar";
import { PendingText } from "@/components/ui/PendingText";
import { StatusMark } from "@/components/ui/StatusMark";
import { StageGrain } from "@/components/workspace/StageGrain";
import { MOTION } from "@/lib/motion/tokens";
import { useAfterLayout, useResizeObserver } from "@/lib/react/observeLayout";
import { usePresentedPaint } from "@/lib/react/useFrames";
import { useLatest } from "@/lib/react/useLatest";
import "./aside-capsule.css";

export interface AsideVadReading {
  readonly active: boolean;
  readonly prob: number;
}

export interface AsideAudioLevels {
  readonly me: number;
  readonly them: number;
}

export interface AsideVadState {
  readonly me: AsideVadReading;
  readonly them: AsideVadReading;
}

export type AsideSpeaker = "none" | "me" | "them";

export interface AsideTurnItem {
  readonly id: string;
  readonly prompt?: string;
  readonly text: string;
  readonly streaming: boolean;
}

export interface AsideTranscriptItem {
  readonly seq: number;
  readonly channel: "me" | "them";
  readonly text: string;
  readonly partial: boolean;
}

export function AsideStage({
  edge,
  manualSize = false,
  children
}: {
  readonly edge: "top" | "bottom";
  readonly manualSize?: boolean;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div className="aside-stage" data-edge={edge} data-sized={manualSize ? "manual" : "auto"}>
      {children}
    </div>
  );
}

export function AsideBody({
  compact = false,
  children
}: {
  readonly compact?: boolean;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div className="aside-capsule__body" data-compact={compact ? "" : undefined}>
      {children}
    </div>
  );
}

export function AsideInset({ children }: { readonly children: ReactNode }): ReactElement {
  return (
    <div className="aside-capsule__inset">
      <StageGrain centered={false} dimmed />
      {children}
    </div>
  );
}

export function AsideRow({
  left,
  center,
  right
}: {
  readonly left?: ReactNode;
  readonly center?: ReactNode;
  readonly right?: ReactNode;
}): ReactElement {
  return (
    <div className="aside-capsule__row">
      {left !== undefined && <div className="aside-capsule__group">{left}</div>}
      {center}
      {right !== undefined && <div className="aside-capsule__actions">{right}</div>}
    </div>
  );
}

export function AsideLead({ children }: { readonly children: ReactNode }): ReactElement {
  return <div className="aside-capsule__lead">{children}</div>;
}

export function AsideMeta({ children }: { readonly children: ReactNode }): ReactElement {
  return <span className="aside-capsule__meta">{children}</span>;
}

export function AsideSpoken({ text }: { readonly text: string }): ReactElement {
  return <p className="aside-capsule__spoken">{text}</p>;
}

const STICK_BOTTOM_THRESHOLD_PX = 24;

function useStickToBottom(contentKey: string | number) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);

  const onScroll = () => {
    const el = scrollRef.current;
    if (el === null) return;
    pinnedRef.current =
      el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_BOTTOM_THRESHOLD_PX;
  };

  const snapIfPinned = () => {
    const el = scrollRef.current;
    if (el === null || !pinnedRef.current) return;
    el.scrollTop = el.scrollHeight;
  };

  useAfterLayout(snapIfPinned, [contentKey]);
  useResizeObserver(scrollRef, snapIfPinned, [], { beforePaint: true });

  return { scrollRef, onScroll };
}

export function AsideBar({
  left,
  center,
  right
}: {
  readonly left: ReactNode;
  readonly center: ReactNode;
  readonly right: ReactNode;
}): ReactElement {
  return (
    <div className="aside-capsule__bar">
      <div className="aside-capsule__group">{left}</div>
      {center}
      <div className="aside-capsule__actions">{right}</div>
    </div>
  );
}

export function AsideSpeakerMark({
  speaker,
  label
}: {
  readonly speaker: AsideSpeaker;
  readonly label: string;
}): ReactElement {
  return (
    <span className="aside-capsule__speaker" data-speaker={speaker}>
      <StatusMark
        kind="dot"
        tone={speaker === "none" ? "neutral" : "accent"}
        live={speaker !== "none"}
        label={label}
      />
    </span>
  );
}

export function AsideTabMark({ tone }: { readonly tone: "me" | "them" }): ReactElement {
  return <span className="aside-capsule__tab-mark" data-tone={tone} aria-hidden />;
}

export function AsideSwitchRow({
  start,
  end
}: {
  readonly start: ReactNode;
  readonly end: ReactNode;
}): ReactElement {
  return (
    <div className="aside-capsule__switch">
      {start}
      <div className="aside-capsule__actions">{end}</div>
    </div>
  );
}

export function AsideWell({
  contentKey,
  children
}: {
  readonly contentKey: string;
  readonly children: ReactNode;
}): ReactElement {
  const { scrollRef, onScroll } = useStickToBottom(contentKey);
  return (
    <div className="aside-capsule__well scroll-frame">
      <EdgeScroll
        ref={scrollRef}
        onScroll={onScroll}
        className="aside-capsule__well-body scroll-frame__body"
      >
        {children}
      </EdgeScroll>
    </div>
  );
}

export function AsideTranscript({
  lines
}: {
  readonly lines: readonly AsideTranscriptItem[];
}): ReactElement {
  if (lines.length === 0) {
    return <p className="aside-capsule__empty">Waiting for speech…</p>;
  }
  return (
    <div className="aside-capsule__lines">
      {lines.map((line) => (
        <p
          key={line.partial ? `partial-${line.channel}-${line.seq}` : `line-${line.seq}`}
          className="aside-capsule__utterance"
          data-speaker={line.channel}
          data-partial={line.partial ? "" : undefined}
        >
          {line.text}
        </p>
      ))}
    </div>
  );
}

export function AsideThread({
  turns,
  tools,
  job,
  empty
}: {
  readonly turns: readonly AsideTurnItem[];
  readonly tools: ReactNode;
  readonly job?: ReactNode;
  readonly empty?: string;
}): ReactElement {
  if (turns.length === 0) {
    return <p className="aside-capsule__empty">{empty}</p>;
  }
  const lastIndex = turns.length - 1;
  return (
    <div className="aside-capsule__thread">
      {turns.map((turn, index) => {
        const latest = index === lastIndex;
        return (
          <div key={turn.id} className="aside-capsule__turn">
            {turn.prompt !== undefined && <p className="aside-capsule__prompt">{turn.prompt}</p>}
            {turn.streaming && turn.text === "" ? (
              <p className="aside-capsule__reply">
                <PendingText>Thinking</PendingText>
              </p>
            ) : (
              <Markdown
                content={turn.text}
                streaming={turn.streaming}
                className="aside-capsule__reply"
              />
            )}
            {latest && !turn.streaming && (
              <Toolbar label="Answer actions" gap="xs" className="aside-capsule__tools">
                {tools}
              </Toolbar>
            )}
            {latest && job}
          </div>
        );
      })}
    </div>
  );
}

export function AsideJobLine({
  mark,
  label
}: {
  readonly mark: ReactNode;
  readonly label: string;
}): ReactElement {
  return (
    <div className="aside-capsule__job">
      {mark}
      <span>{label}</span>
    </div>
  );
}

export function AsideErrorRow({
  mark,
  message,
  action
}: {
  readonly mark: ReactNode;
  readonly message: string;
  readonly action: ReactNode;
}): ReactElement {
  return (
    <div className="aside-capsule__row" data-align="start">
      <div className="aside-capsule__group">
        {mark}
        <span className="aside-capsule__message">{message}</span>
      </div>
      <div className="aside-capsule__actions">{action}</div>
    </div>
  );
}

export function AsideInputRow({
  ref,
  nested = false,
  label,
  placeholder,
  value,
  disabled = false,
  start,
  end,
  onChange,
  onKeyDown,
  onFocus,
  onBlur
}: {
  readonly ref: Ref<HTMLInputElement>;
  readonly nested?: boolean;
  readonly label: string;
  readonly placeholder: string;
  readonly value: string;
  readonly disabled?: boolean;
  readonly start?: ReactNode;
  readonly end?: ReactNode;
  readonly onChange: ChangeEventHandler<HTMLInputElement>;
  readonly onKeyDown: KeyboardEventHandler<HTMLInputElement>;
  readonly onFocus?: FocusEventHandler<HTMLInputElement>;
  readonly onBlur?: FocusEventHandler<HTMLInputElement>;
}): ReactElement {
  return (
    <div className="aside-capsule__field" data-nested={nested ? "" : undefined}>
      {start !== undefined && <div className="aside-capsule__actions">{start}</div>}
      <Input
        ref={ref}
        appearance="contained"
        aria-label={label}
        placeholder={placeholder}
        value={value}
        disabled={disabled}
        autoComplete="off"
        spellCheck={false}
        onChange={onChange}
        onKeyDown={onKeyDown}
        onFocus={onFocus}
        onBlur={onBlur}
      />
      {end !== undefined && <div className="aside-capsule__actions">{end}</div>}
    </div>
  );
}

interface WaveSample {
  readonly me: number;
  readonly them: number;
  readonly meSpeech: boolean;
  readonly themSpeech: boolean;
}

const WAVE_PITCH = 4;
const WAVE_BAR = 2;
const WAVE_BAR_MS = 75;
const WAVE_HISTORY = 240;
const WAVE_ATTACK_MS = 30;
const WAVE_DECAY_MS = 120;
const WAVE_FADE = 0.32;
const WAVE_REST_ALPHA = 0.28;
const SILENT_LEVELS: AsideAudioLevels = { me: 0, them: 0 };
const SILENT_VAD: AsideVadReading = { active: false, prob: 0 };

class AsideWaveChannel {
  live = 0;
  speech = false;
  private sum = 0;
  private speechMs = 0;

  feed(rms: number, vad: AsideVadReading, dtMs: number): void {
    const raw = Math.min(1, Math.max(0, (rms - 0.004) / (0.12 - 0.004))) ** 0.58;
    const gated = vad.active ? Math.max(raw, 0.22 + vad.prob * 0.25) : raw * 0.28;
    const tau = gated > this.live ? WAVE_ATTACK_MS : WAVE_DECAY_MS;
    this.live += (gated - this.live) * (1 - Math.exp(-dtMs / tau));
    this.speech = vad.active;
    this.sum += gated * dtMs;
    if (vad.active) this.speechMs += dtMs;
  }

  take(spent: number): { readonly level: number; readonly speech: boolean } {
    const sample = {
      level: spent > 0 ? this.sum / spent : this.live,
      speech: spent > 0 && this.speechMs >= spent * 0.35
    };
    this.sum = 0;
    this.speechMs = 0;
    return sample;
  }
}

class AsideWaveLine {
  readonly bars: WaveSample[] = [];
  readonly me = new AsideWaveChannel();
  readonly them = new AsideWaveChannel();
  phase = 0;
  private spent = 0;

  feed(levels: AsideAudioLevels, vads: AsideVadState, dtMs: number): void {
    this.me.feed(levels.me, vads.me, dtMs);
    this.them.feed(levels.them, vads.them, dtMs);
    this.spent += dtMs;
    this.phase += dtMs / WAVE_BAR_MS;
    while (this.phase >= 1) {
      const me = this.me.take(this.spent);
      const them = this.them.take(this.spent);
      this.bars.push({
        me: me.level,
        them: them.level,
        meSpeech: me.speech,
        themSpeech: them.speech
      });
      this.spent = 0;
      this.phase -= 1;
    }
    if (this.bars.length > WAVE_HISTORY) this.bars.splice(0, this.bars.length - WAVE_HISTORY);
  }

  livePeak(): WaveSample {
    return {
      me: this.me.live,
      them: this.them.live,
      meSpeech: this.me.speech,
      themSpeech: this.them.speech
    };
  }
}

interface WaveInk {
  readonly me: string;
  readonly them: string;
  readonly rest: string;
}

function drawBar(
  g: CanvasRenderingContext2D,
  x: number,
  mid: number,
  height: number,
  color: string,
  alpha: number
): void {
  g.fillStyle = color;
  g.globalAlpha = alpha;
  g.beginPath();
  g.roundRect(x, mid - height / 2, WAVE_BAR, height, 1);
  g.fill();
}

function drawSample(
  g: CanvasRenderingContext2D,
  sample: WaveSample | undefined,
  x: number,
  box: number,
  ink: WaveInk
): void {
  const mid = box / 2;
  if (sample === undefined) {
    drawBar(g, x, mid, WAVE_BAR, ink.rest, WAVE_REST_ALPHA);
    return;
  }
  const full = (level: number) => Math.max(WAVE_BAR, level * box * 0.83);
  if (sample.meSpeech && sample.themSpeech) {
    const height = full(Math.max(sample.me, sample.them));
    g.save();
    g.beginPath();
    g.rect(x, 0, WAVE_BAR, mid);
    g.clip();
    drawBar(g, x, mid, height, ink.me, 0.95);
    g.restore();
    g.save();
    g.beginPath();
    g.rect(x, mid, WAVE_BAR, mid);
    g.clip();
    drawBar(g, x, mid, height, ink.them, 0.95);
    g.restore();
    return;
  }
  if (sample.meSpeech) {
    drawBar(g, x, mid, full(sample.me), ink.me, 0.95);
    return;
  }
  if (sample.themSpeech) {
    drawBar(g, x, mid, full(sample.them), ink.them, 0.95);
    return;
  }
  drawBar(g, x, mid, full(Math.max(sample.me, sample.them)), ink.rest, WAVE_REST_ALPHA);
}

export function AsideWave({
  readLevels,
  readVads,
  muted = false,
  busy = false
}: {
  readonly readLevels: () => AsideAudioLevels;
  readonly readVads: () => AsideVadState;
  readonly muted?: boolean;
  readonly busy?: boolean;
}): ReactElement {
  const canvas = useRef<HTMLCanvasElement>(null);
  const line = useRef(new AsideWaveLine());
  const isBusy = useLatest(busy);
  const isMuted = useLatest(muted);
  const reduced = useReducedMotionConfig() === true;

  usePresentedPaint(
    () => {
      const el = canvas.current;
      if (!el) return null;
      let last = performance.now();
      let busySince: number | undefined;
      return (now: number) => {
        const dt = Math.min(50, Math.max(0, now - last));
        last = now;
        busySince = isBusy.current ? (busySince ?? now) : undefined;
        if (busySince === undefined) {
          const silent = isMuted.current;
          line.current.feed(
            silent ? SILENT_LEVELS : readLevels(),
            silent ? { me: SILENT_VAD, them: SILENT_VAD } : readVads(),
            dt
          );
        }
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
        const styles = getComputedStyle(el);
        const rest = styles.color;
        const ink: WaveInk = {
          me: styles.getPropertyValue("--aside-me").trim() || rest,
          them: styles.getPropertyValue("--aside-them").trim() || rest,
          rest
        };
        const count = Math.ceil(width / WAVE_PITCH) + 2;
        if (busySince !== undefined) {
          const since = now - busySince;
          const settled = reduced ? 1 : Math.min(1, since / (MOTION.base * 1000));
          const period = MOTION.shimmer * 1000;
          const band =
            settled >= 1 && !reduced ? ((since % period) / period) * (width + 80) - 40 : undefined;
          for (let index = 0; index < count; index += 1) {
            const x = width - WAVE_BAR - WAVE_PITCH * index;
            if (x < -WAVE_BAR) break;
            const glow = band === undefined ? 0 : Math.exp(-(((x - band) / 26) ** 2));
            const fromHeight = Math.max(WAVE_BAR, line.current.me.live * height * 0.83);
            const barHeight = fromHeight + (WAVE_BAR - fromHeight) * (1 - (1 - settled) ** 3);
            drawBar(g, x, height / 2, barHeight, glow > 0.2 ? ink.me : rest, 0.32 + 0.63 * glow);
          }
        } else {
          const offset = reduced ? 0 : line.current.phase;
          for (let index = 0; index < count; index += 1) {
            const x = width - WAVE_BAR - WAVE_PITCH * (index + offset);
            if (x < -WAVE_BAR) break;
            const sample =
              index === 0
                ? line.current.livePeak()
                : line.current.bars[line.current.bars.length - index];
            drawSample(g, sample, x, height, ink);
          }
        }
        g.globalAlpha = 1;
        g.globalCompositeOperation = "destination-in";
        const fade = g.createLinearGradient(0, 0, width, 0);
        fade.addColorStop(0, "transparent");
        fade.addColorStop(WAVE_FADE, "black");
        fade.addColorStop(1, "black");
        g.fillStyle = fade;
        g.fillRect(0, 0, width, height);
        g.globalCompositeOperation = "source-over";
      };
    },
    { everyMs: reduced ? 1_000 : null, restartOn: [readLevels, readVads, reduced] }
  );

  return <canvas ref={canvas} className="aside-capsule__wave" aria-hidden />;
}
