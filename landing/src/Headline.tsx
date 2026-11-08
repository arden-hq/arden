import { useEffect, useState } from "react";

const VERBS = ["meant", "planned", "promised", "hoped", "intended"] as const;
const HOLD_MS = 2600;
const HOME_HOLD_MS = 5200;
const OUT_MS = 220;

export function Headline() {
  const [index, setIndex] = useState(0);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (leaving) {
      const timer = setTimeout(() => {
        setIndex((i) => (i + 1) % VERBS.length);
        setLeaving(false);
      }, OUT_MS);
      return () => clearTimeout(timer);
    }
    const timer = setTimeout(() => setLeaving(true), index === 0 ? HOME_HOLD_MS : HOLD_MS);
    return () => clearTimeout(timer);
  }, [index, leaving]);

  return (
    <h1 className="light-clear" aria-label="Everything you meant to do, done.">
      <span aria-hidden="true">
        <span className="headline-line">Everything you</span>
        <span className="headline-line">
          <em className={leaving ? "turn turn--out" : "turn"} key={index}>
            {VERBS[index]}
          </em>
        </span>
        <span className="headline-line">to do, done.</span>
      </span>
    </h1>
  );
}
