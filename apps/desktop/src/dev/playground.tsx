import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "@fontsource-variable/newsreader/opsz.css";
import "@/styles.css";
import "@/components/workspace/peek-ticket.css";
import { ICON_STROKE, IconContext } from "@/components/iconContext";
import { Moon, Sun } from "@/components/icons";
import { SurfaceHead } from "@/components/layout/Layout";
import { SurfaceKindContext } from "@/components/layout/surfaceKindContext";
import { Button } from "@/components/ui/Button";
import { setRootSwitch } from "@/lib/dom/rootRules";
import { afterFrames, type Cancel } from "@/lib/dom/schedule";
import { installBoardMotion } from "@/lib/motion/boardMotion";
import { ICON } from "@/lib/theme/icons";
import { loadPrefs } from "@/stores/prefs";
import { APPROVAL_FLOW_SCENE } from "./playground/approvalFlowScene";
import { MATERIALS_SCENE } from "./playground/materialsScene";
import { ONBOARDING_SCENE } from "./playground/onboardingScene";
import type { PlaygroundFrame, PlaygroundScene } from "./playground/scenes";
import { SPACE_PANEL_SCENE } from "./playground/spacePanelScene";
import { TASKS_SCENE } from "./playground/tasksScene";

installBoardMotion(loadPrefs().reduceMotion);

const SCENES: readonly [PlaygroundScene, ...PlaygroundScene[]] = [
  APPROVAL_FLOW_SCENE,
  SPACE_PANEL_SCENE,
  ONBOARDING_SCENE,
  TASKS_SCENE,
  MATERIALS_SCENE
];
const WIDTHS = [340, 384, 440] as const;

type ThemeMode = "light" | "dark" | "split";

let settleTheme: Cancel | undefined;

function applyRootTheme(theme: "light" | "dark"): void {
  const root = document.documentElement;
  setRootSwitch("themeSwitching", "");
  root.dataset.theme = theme;
  void root.offsetHeight;
  settleTheme?.();
  settleTheme = afterFrames(2, () => setRootSwitch("themeSwitching", undefined));
}

const INITIAL_THEME: "light" | "dark" = matchMedia("(prefers-color-scheme: dark)").matches
  ? "dark"
  : "light";
applyRootTheme(INITIAL_THEME);

function FrameCard({
  frame,
  width,
  scheme
}: {
  readonly frame: PlaygroundFrame;
  readonly width: number;
  readonly scheme?: "light" | "dark" | undefined;
}): React.JSX.Element {
  return (
    <figure className="m-0 grid gap-2.5 justify-items-start content-start">
      <figcaption className="flex items-baseline gap-2 px-1">
        <span className="text-label font-medium text-ink">
          {scheme ? `${frame.label} · ${scheme}` : frame.label}
        </span>
        <span className="text-metadata text-muted">{frame.caption}</span>
      </figcaption>
      <div
        className={frame.bare ? "p-2" : "p-6 rounded-card bg-bg border border-line"}
        data-theme={scheme}
        style={scheme ? { colorScheme: scheme } : undefined}
      >
        {frame.render(width)}
      </div>
    </figure>
  );
}

function Playground(): React.JSX.Element {
  const [sceneId, setSceneId] = useState(SCENES[0].id);
  const [focusId, setFocusId] = useState<string>("all");
  const [themeMode, setThemeMode] = useState<ThemeMode>(INITIAL_THEME);
  const [width, setWidth] = useState<(typeof WIDTHS)[number]>(384);

  const scene = SCENES.find((entry) => entry.id === sceneId) ?? SCENES[0];
  const visibleFrames =
    focusId === "all" ? scene.frames : scene.frames.filter((frame) => frame.id === focusId);

  const selectTheme = (next: ThemeMode) => {
    setThemeMode(next);
    if (next === "light" || next === "dark") applyRootTheme(next);
  };

  return (
    <div className="h-dvh overflow-hidden bg-sunken text-ink flex flex-col">
      <div className="flex-none bg-paper border-b border-line px-3">
        <SurfaceKindContext value="bar">
          <SurfaceHead
            title="Arden Playground"
            nav={
              <div className="flex flex-wrap items-center gap-2 py-2">
                <span className="text-label font-semibold tracking-[var(--tracking-heading)] text-ink mr-1">
                  Arden Playground
                </span>
                <div className="flex items-center gap-1">
                  {SCENES.map((entry) => (
                    <Button
                      key={entry.id}
                      size="sm"
                      variant="ghost"
                      active={entry.id === scene.id}
                      onClick={() => {
                        setSceneId(entry.id);
                        setFocusId("all");
                      }}
                    >
                      {entry.label}
                    </Button>
                  ))}
                </div>
                <span className="text-muted text-metadata">|</span>
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    active={focusId === "all"}
                    onClick={() => setFocusId("all")}
                  >
                    All ({scene.frames.length})
                  </Button>
                  {scene.frames.map((frame) => (
                    <Button
                      key={frame.id}
                      size="sm"
                      variant="ghost"
                      active={focusId === frame.id}
                      onClick={() => setFocusId(frame.id)}
                    >
                      {frame.label}
                    </Button>
                  ))}
                </div>
              </div>
            }
            actions={
              <div className="flex items-center gap-3 py-2">
                {scene.id === "tasks" && (
                  <div className="flex items-center gap-1">
                    {WIDTHS.map((option) => (
                      <Button
                        key={option}
                        size="sm"
                        variant="ghost"
                        active={width === option}
                        onClick={() => setWidth(option)}
                      >
                        {option}px
                      </Button>
                    ))}
                  </div>
                )}
                <div className="flex items-center gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    active={themeMode === "light"}
                    onClick={() => selectTheme("light")}
                  >
                    <Sun size={ICON.SM} />
                    Light
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    active={themeMode === "dark"}
                    onClick={() => selectTheme("dark")}
                  >
                    <Moon size={ICON.SM} />
                    Dark
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    active={themeMode === "split"}
                    onClick={() => selectTheme("split")}
                  >
                    Split
                  </Button>
                </div>
              </div>
            }
          />
        </SurfaceKindContext>
      </div>

      <main className="flex-1 min-h-0 p-7 overflow-y-auto overscroll-contain">
        <div className="flex flex-wrap items-start gap-8">
          {visibleFrames.map((frame) =>
            themeMode === "split" ? (
              <div key={frame.id} className="flex flex-wrap items-start gap-5">
                <FrameCard frame={frame} width={width} scheme="light" />
                <FrameCard frame={frame} width={width} scheme="dark" />
              </div>
            ) : (
              <FrameCard key={frame.id} frame={frame} width={width} />
            )
          )}
        </div>
      </main>
    </div>
  );
}

const root = document.querySelector<HTMLDivElement>("#app");
if (!root) throw new Error("Missing #app");
createRoot(root).render(
  <StrictMode>
    <IconContext.Provider value={{ color: "currentColor", strokeWidth: ICON_STROKE }}>
      <Playground />
    </IconContext.Provider>
  </StrictMode>
);
