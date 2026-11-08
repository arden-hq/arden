import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { SceneName } from "./data";
import { SCREEN } from "./mac/controller";
import { MacDesktop, type Take } from "./mac/MacDesktop";

export interface Moment {
  readonly scene: SceneName;
  readonly title: string;
  readonly detail: string;
}

interface DemoStageProps {
  readonly label: string;
  readonly title: ReactNode;
  readonly moments: readonly Moment[];
  readonly flip?: boolean;
  readonly lazy?: boolean;
}

const DETAIL_GAP_REM = 0.375;

const BETWEEN_MS = 1800;

interface Run {
  readonly scene: SceneName;
  readonly ms: number;
  readonly started: number;
}

export function DemoStage({ label, title, moments, flip = false, lazy = false }: DemoStageProps) {
  const first = moments[0];
  const [play, setPlay] = useState<Take | undefined>(first && { scene: first.scene, take: 0 });
  const [scale, setScale] = useState(1);
  const [run, setRun] = useState<Run>();
  const [auto, setAuto] = useState(true);
  const [onScreen, setOnScreen] = useState(false);
  const [shown, setShown] = useState(false);
  const section = useRef<HTMLElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const autoRef = useRef(true);
  const onScreenRef = useRef(false);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => setScale(Math.min(1, el.clientWidth / SCREEN.width));
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    fit();
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const ol = list.current;
    if (!ol) return;
    let width = -1;
    const fit = () => {
      if (ol.clientWidth === width) return;
      width = ol.clientWidth;
      let base = 0;
      let longest = 0;
      for (const button of ol.querySelectorAll("button")) {
        const detail = button.querySelector<HTMLElement>(".stage-moment__detail");
        if (!detail?.firstElementChild) continue;
        base += button.getBoundingClientRect().height - detail.getBoundingClientRect().height;
        longest = Math.max(longest, detail.firstElementChild.scrollHeight);
      }
      ol.style.minHeight = `${base + longest + DETAIL_GAP_REM * parseFloat(getComputedStyle(document.documentElement).fontSize)}px`;
    };
    const observer = new ResizeObserver(fit);
    observer.observe(ol);
    void document.fonts.ready.then(() => {
      width = -1;
      fit();
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const el = section.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        const now = entry?.isIntersecting ?? false;
        if (now === onScreenRef.current) return;
        onScreenRef.current = now;
        setOnScreen(now);
        if (now) setPlay((current) => current && { scene: current.scene, take: current.take + 1 });
        else {
          clearTimeout(next.current);
          setRun(undefined);
        }
      },
      { threshold: 0.25 },
    );
    observer.observe(el);
    const reveal = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        setShown(true);
        reveal.disconnect();
      },
      { threshold: 0.08 },
    );
    reveal.observe(el);
    return () => {
      observer.disconnect();
      reveal.disconnect();
    };
  }, []);

  const pick = (scene: SceneName) => setPlay((current) => ({ scene, take: (current?.take ?? 0) + 1 }));

  const next = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(next.current), []);
  const onDone = (scene: SceneName) => {
    if (!autoRef.current) return;
    const at = moments.findIndex((moment) => moment.scene === scene);
    const following = moments[(at + 1) % moments.length];
    if (!following) return;
    clearTimeout(next.current);
    next.current = setTimeout(() => autoRef.current && onScreenRef.current && pick(following.scene), BETWEEN_MS);
  };

  const choose = (scene: SceneName) => {
    autoRef.current = false;
    setAuto(false);
    clearTimeout(next.current);
    pick(scene);
  };

  return (
    <section ref={section} className={flip ? "stage stage--flip" : "stage"} aria-label={label} data-shown={shown || undefined}>
      <div className="stage-copy">
        <h2 className="stage-title">{title}</h2>
        <ol ref={list} className="stage-moments" role="tablist" aria-orientation="vertical">
          {moments.map((moment, i) => {
            const selected = moment.scene === play?.scene;
            return (
              <li key={moment.scene}>
                <button type="button" role="tab" aria-selected={selected} onClick={() => choose(moment.scene)}>
                  <span className="stage-moment__index" aria-hidden="true">
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  <span className="stage-moment__title">{moment.title}</span>
                  <span className="stage-moment__detail">
                    <span>{moment.detail}</span>
                  </span>
                  {selected && auto && run?.scene === moment.scene && (
                    <span className="stage-moment__progress" key={run.started} style={{ animationDuration: `${run.ms + BETWEEN_MS}ms` }} aria-hidden="true" />
                  )}
                </button>
              </li>
            );
          })}
        </ol>
      </div>
      <div className="stage-fit" ref={box}>
        <div className="stage-screen" style={{ width: SCREEN.width * scale, height: SCREEN.height * scale }}>
          <div className="stage-scaled" style={{ transform: `scale(${scale})` }}>
            {play && (
              <MacDesktop
                play={play}
                paused={!onScreen}
                onPlaying={(scene, ms) => setRun({ scene, ms, started: performance.now() })}
                onDone={onDone}
                lazy={lazy}
              />
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
