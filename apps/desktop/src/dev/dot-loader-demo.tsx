import { ICON } from "@/lib/theme/icons";
import { ROOT_THEME, rootThemeIsDark } from "@/lib/theme/rootTheme";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/geist";
import "@/styles.css";
import "@/components/layout/inset.css";
import { DotLoader, type DotLoaderVariant } from "@/components/ui/DotLoader";
import { installBoardMotion } from "@/lib/motion/boardMotion";
import { loadPrefs } from "@/stores/prefs";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { RunDotLoader } from "@/components/ui/RunDotLoader";
import { withCssVars } from "@/lib/dom/cssVars";
import { useVisibilityPoll } from "@/lib/react/useVisibilityPoll";
import { DOT_LOADER_CHROMA, type DotLoaderChroma } from "@/components/ui/DotLoaderValues";

installBoardMotion(loadPrefs().reduceMotion);

const VARIANTS: readonly DotLoaderVariant[] = [
  "drip",
  "click",
  "wave",
  "relay",
  "fill",
  "tighten",
  "flicker",
  "breathe",
  "unread",
  "queue"
];
const CHROMAS: readonly DotLoaderChroma[] = Object.values(DOT_LOADER_CHROMA);
const VERBS: Record<DotLoaderVariant, string> = {
  drip: "Thinking",
  click: "Working",
  wave: "Writing",
  relay: "Agent working",
  fill: "Running workflow",
  tighten: "Compacting",
  flicker: "Reconnecting",
  breathe: "Awaiting approval",
  unread: "Answered",
  queue: "Queued"
};

const muted: React.CSSProperties = { color: "var(--muted)" };

document.documentElement.dataset.theme ??= matchMedia("(prefers-color-scheme: dark)").matches
  ? ROOT_THEME.dark
  : ROOT_THEME.light;

function Card({
  variant,
  chroma
}: {
  variant: DotLoaderVariant;
  chroma: DotLoaderChroma;
}): React.JSX.Element {
  return (
    <div
      style={{
        display: "grid",
        justifyItems: "center",
        gap: 14,
        padding: "22px 16px 16px",
        borderRadius: 16,
        background: "var(--panel)",
        border: "1px solid color-mix(in srgb, var(--ink) 6%, transparent)"
      }}
    >
      <div style={{ display: "flex", alignItems: "end", gap: 20, color: "var(--ink)" }}>
        <DotLoader variant={variant} chroma={chroma} size={ICON.XL} />
        <DotLoader variant={variant} chroma={chroma} size={ICON.MD} />
      </div>
      <div
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 8,
          padding: "6px 12px 6px 8px",
          borderRadius: 999,
          background: "var(--panel-strong)",
          color: "var(--ink)",
          fontSize: 13
        }}
      >
        <DotLoader variant={variant} chroma={chroma} size={ICON.XL} />
        <span style={muted}>{VERBS[variant]}…</span>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, ...muted }}>
        <DotLoader variant={variant} chroma={chroma} size={ICON.MD} />
        <span>Reading files</span>
        <span style={{ opacity: 0.7 }}>src/app.ts</span>
      </div>
      <div style={{ fontSize: 12, ...muted }}>
        <b style={{ color: "var(--ink)", fontWeight: 600 }}>{variant}</b> · chroma {chroma}
      </div>
    </div>
  );
}

const LOOP_S = 24;
const RUN_END_S = 21.5;

type Work = "model" | "tool";

interface Beat {
  readonly from: number;
  readonly work: Work;
  readonly text: string;
  readonly waiting: boolean;
}

const BEATS: readonly Beat[] = [
  { from: 0, work: "model", text: "Thinking", waiting: false },
  { from: 1.5, work: "tool", text: "Searching the web · dot loaders", waiting: false },
  { from: 3.4, work: "model", text: "Thinking", waiting: false },
  { from: 3.7, work: "tool", text: "Reading · 3 files", waiting: false },
  { from: 5.4, work: "model", text: "Thinking", waiting: false },
  { from: 7, work: "tool", text: "Will run · bun test", waiting: true },
  { from: 9.4, work: "tool", text: "Running · bun test", waiting: false },
  { from: 19, work: "model", text: "Checking the result", waiting: false }
];

const FIRST_BEAT: Beat = { from: 0, work: "model", text: "Thinking", waiting: false };
function beatAt(at: number): Beat {
  return BEATS.findLast((beat) => beat.from <= at) ?? FIRST_BEAT;
}

function useRunClock(): number {
  const [at, setAt] = useState(0);
  const [begin] = useState(() => performance.now());
  useVisibilityPoll(() => setAt(((performance.now() - begin) / 1000) % LOOP_S), 100, {
    runNow: false
  });
  return at;
}

function LiveStrip({ at }: { at: number }): React.JSX.Element {
  const done = at >= RUN_END_S;
  const beat = beatAt(at);
  const text = done ? `Worked for ${Math.round(RUN_END_S)}s` : beat.text;
  return (
    <div
      style={withCssVars({
        "--trail-inset": "0px",
        "--trail-gutter": "1rem",
        "--trail-glyph": "14px",
        "--trail-gap": "var(--space-2-5)"
      })}
    >
      <div className="board-live-row" data-inset="live-row" data-active="true">
        <BlurSwap swapKey={done ? "done" : "run"} variant="drift" className="board-live-row__glyph">
          {!done && <RunDotLoader work={beat.work} paused={beat.waiting} />}
        </BlurSwap>
        <span className="board-live-row__label">
          <BlurSwap swapKey={text} variant="drift" className="max-w-full">
            <span className={done || beat.waiting ? "truncate" : "truncate dp-running-text"}>
              {text}
            </span>
          </BlurSwap>
        </span>
      </div>
    </div>
  );
}

function InUse(): React.JSX.Element {
  const at = useRunClock();
  return (
    <section
      style={{
        padding: "20px 22px",
        borderRadius: 16,
        background: "var(--panel)",
        border: "1px solid color-mix(in srgb, var(--ink) 6%, transparent)",
        marginBottom: 32
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          fontSize: 12,
          ...muted,
          marginBottom: 14
        }}
      >
        <span>Live strip · a scripted run, loops every {LOOP_S}s</span>
        <span style={{ fontVariantNumeric: "tabular-nums" }}>{at.toFixed(1)}s</span>
      </div>
      <LiveStrip at={at} />
    </section>
  );
}

function Demo(): React.JSX.Element {
  const [dark, setDark] = useState(rootThemeIsDark);
  const flip = () => {
    document.documentElement.dataset.theme = dark ? ROOT_THEME.light : ROOT_THEME.dark;
    setDark(!dark);
  };
  return (
    <main
      style={{
        height: "100vh",
        overflowY: "auto",
        boxSizing: "border-box",
        padding: "40px 24px 80px",
        background: "var(--paper)",
        color: "var(--ink)",
        font: "14px/1.4 var(--sans)"
      }}
    >
      <div style={{ maxWidth: 860, margin: "0 auto" }}>
        <div
          style={{
            display: "flex",
            alignItems: "baseline",
            justifyContent: "space-between",
            gap: 16
          }}
        >
          <h1 style={{ fontSize: 15, fontWeight: 600, margin: 0 }}>Dot loaders</h1>
          <button
            type="button"
            onClick={flip}
            style={{
              font: "inherit",
              fontSize: 13,
              padding: "4px 10px",
              borderRadius: 8,
              border: "1px solid color-mix(in srgb, var(--ink) 12%, transparent)",
              background: "var(--card)",
              color: "var(--ink)",
              cursor: "pointer"
            }}
          >
            {dark ? "Light" : "Dark"}
          </button>
        </div>
        <p style={{ ...muted, margin: "4px 0 24px", maxWidth: "62ch" }}>
          Baked frames stepped by CSS. 20 and 16 px, in a pill, in a tool row.
        </p>
        <InUse />
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(250px, 1fr))",
            gap: 12
          }}
        >
          {VARIANTS.flatMap((variant) =>
            CHROMAS.map((chroma) => (
              <Card key={`${variant}-${chroma}`} variant={variant} chroma={chroma} />
            ))
          )}
        </div>
        <h2 style={{ fontSize: 13, fontWeight: 600, margin: "36px 0 4px" }}>Fifty at once</h2>
        <p style={{ ...muted, margin: "0 0 12px", fontSize: 13 }}>
          No script runs per frame, so a long list of running rows costs about what one does.
        </p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, color: "var(--ink)" }}>
          {Array.from({ length: 50 }, (_, i) => (
            <DotLoader
              key={i}
              variant={VARIANTS[i % 2] ?? "drip"}
              chroma={CHROMAS[Math.floor(i / 2) % 3] ?? "none"}
              size={ICON.MD}
            />
          ))}
        </div>
      </div>
    </main>
  );
}

const root = document.querySelector<HTMLDivElement>("#app");
if (!root) throw new Error("Missing #app");
createRoot(root).render(
  <StrictMode>
    <Demo />
  </StrictMode>
);
