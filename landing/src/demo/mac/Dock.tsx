import { type ReactNode, type Ref, useRef } from "react";
import { DEMO_BASE } from "../data";
import { useNow } from "./useNow";

const REST_PX = 50;
const GROW_PX = 26;
const REACH_PX = 140;

interface DockProps {
  readonly ardenRef: Ref<HTMLSpanElement>;
  readonly running: boolean;
}

function Tile({ kind, running, children, tileRef }: { kind: string; running?: boolean; children: ReactNode; tileRef?: Ref<HTMLSpanElement> }) {
  return (
    <span className={`mac-dock__tile mac-dock__tile--${kind}`} ref={tileRef}>
      {children}
      {running !== undefined && <i className="mac-dock__dot" style={{ opacity: running ? undefined : 0 }} />}
    </span>
  );
}

export function Dock({ ardenRef, running }: DockProps) {
  const dock = useRef<HTMLElement>(null);
  const now = useNow();

  const magnify = (clientX: number | undefined) => {
    const el = dock.current;
    if (!el) return;
    const k = el.getBoundingClientRect().width / el.offsetWidth || 1;
    for (const tile of el.querySelectorAll<HTMLElement>(".mac-dock__tile")) {
      if (clientX === undefined) {
        tile.style.removeProperty("--size");
        continue;
      }
      const box = tile.getBoundingClientRect();
      const distance = Math.abs(clientX - (box.left + box.width / 2)) / k;
      tile.style.setProperty("--size", `${REST_PX + GROW_PX * Math.max(0, 1 - distance / REACH_PX)}px`);
    }
  };

  return (
    <nav className="mac-dock" aria-hidden="true" ref={dock} onMouseMove={(event) => magnify(event.clientX)} onMouseLeave={() => magnify(undefined)}>
      <Tile kind="files" running>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <path d="M3 7h7l2 2h9v10H3z" />
        </svg>
      </Tile>
      <Tile kind="web">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
          <circle cx="12" cy="12" r="8.5" />
          <path d="M3.5 12h17M12 3.5c2.6 2.4 2.6 14.6 0 17M12 3.5c-2.6 2.4-2.6 14.6 0 17" />
        </svg>
      </Tile>
      <Tile kind="mail" running>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <rect x="3" y="6" width="18" height="12" rx="2" />
          <path d="m3 7 9 6 9-6" />
        </svg>
      </Tile>
      <Tile kind="calendar">
        <span>{now.toLocaleDateString("en-US", { month: "short" }).toUpperCase()}</span>
        <b>{now.getDate()}</b>
      </Tile>
      <Tile kind="notes">
        <svg viewBox="0 0 24 24" fill="none" stroke="#8a6d00" strokeWidth="1.8">
          <path d="M7 8h10M7 12h10M7 16h6" />
        </svg>
      </Tile>
      <Tile kind="terminal">
        <svg viewBox="0 0 24 24" fill="none" stroke="#e5e5ea" strokeWidth="1.8">
          <path d="m6 8 4 4-4 4M12 16h6" />
        </svg>
      </Tile>
      <span className="mac-dock__sep" />
      <Tile kind="arden" running={running} tileRef={ardenRef}>
        <picture>
          <source srcSet={`${DEMO_BASE}/arden-icon-dark.png`} media="(prefers-color-scheme: dark)" />
          <img src={`${DEMO_BASE}/arden-icon.png`} alt="" />
        </picture>
      </Tile>
    </nav>
  );
}
