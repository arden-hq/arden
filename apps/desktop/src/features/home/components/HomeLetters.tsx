import { useSharedTimeTicker } from "@/hooks/useTimeTicker";
import { formatClock } from "@arden-hq/std/time";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotionConfig } from "motion/react";
import type { HomeLetterResponse } from "@arden-hq/protocol/runs";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { TEXT_BLOCK_ENTER, TEXT_SWAP_TRANSITION } from "@/lib/motion/tokens";
import { HomeLetter } from "./HomeLetter";
import { reduceMotion } from "@/lib/motion/reduceMotion";

function nextLetterFrom(
  nextAt: string | null,
  now: Date
): { day: string; time: string } | undefined {
  if (nextAt === null) return undefined;
  const at = new Date(nextAt);
  const time = formatClock(at);
  const days = Math.round((startOf(at) - startOf(now)) / 86_400_000);
  if (days <= 0) return { day: "", time };
  if (days === 1) return { day: "tomorrow", time };
  return { day: at.toLocaleDateString([], { weekday: "long" }), time };
}

function firstLetterPhrase(nextAt: string | null, now: Date): string {
  const next = nextLetterFrom(nextAt, now);
  if (next === undefined) return "soon";
  return next.day === "" ? `at ${next.time}` : `${next.day} at ${next.time}`;
}

const startOf = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

function dayLabel(at: Date, now: Date): string {
  const days = Math.round((startOf(now) - startOf(at)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return at.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
}

const shortDate = (at: Date) => at.toLocaleDateString([], { day: "numeric", month: "short" });

const WEEK = 7;

type Letters = HomeLetterResponse["letters"];
interface Day {
  readonly key: number;
  readonly label: string;
  readonly letters: Letters;
}

export function HomeLetters({
  letters,
  generation,
  nextAt,
  refresh,
  onRetry,
  onWriteNow,
  writeAsked = false,
  paused = false,
  onResume,
  today,
  now: nowProp
}: {
  letters: Letters;
  generation: HomeLetterResponse["generation"];
  nextAt: HomeLetterResponse["next_at"];
  refresh: "ok" | "failed";
  onRetry: () => void;
  onWriteNow?: (() => void) | undefined;
  writeAsked?: boolean;
  paused?: boolean;
  onResume?: (() => void) | undefined;
  today?: ReactNode;
  now?: Date;
}) {
  const tick = useSharedTimeTicker();
  const now = useMemo(() => nowProp ?? new Date(tick), [nowProp, tick]);
  const writing = generation !== "idle" || writeAsked ? "writing" : "idle";
  const status = refresh === "failed" ? "failed" : writing;
  const nextLine = nextLetterLine({ writing: status === "writing", paused, nextAt, now });
  const [showOlder, setShowOlder] = useState(false);
  const hasToday = today !== undefined && today !== null;
  const days = useMemo(() => {
    const byDay = new Map<number, Letters[number][]>();
    for (const letter of letters) {
      if (letter.body.paragraphs.length === 0) continue;
      const key = startOf(new Date(letter.generated_at));
      byDay.set(key, [...(byDay.get(key) ?? []), letter]);
    }
    const todayKey = startOf(now);
    if ((byDay.size > 0 || hasToday) && !byDay.has(todayKey)) byDay.set(todayKey, []);
    return [...byDay.entries()]
      .sort((left, right) => right[0] - left[0])
      .map(([key, dayLetters]): Day => ({
        key,
        label: dayLabel(new Date(key), now),
        letters: [...dayLetters].sort((left, right) =>
          right.generated_at.localeCompare(left.generated_at)
        )
      }));
  }, [letters, now, hasToday]);
  const recent = days.slice(0, WEEK);
  const older = days.slice(WEEK);
  const shown = showOlder ? days : recent;
  const olderCount = older.reduce((count, day) => count + day.letters.length, 0);
  const [newestOlder] = older;
  const oldestOlder = older.at(-1);

  const trackRef = useRef<HTMLDivElement>(null);
  const sectionRefs = useRef<(HTMLElement | null)[]>([]);
  const nextRef = useRef<HTMLParagraphElement>(null);
  const [current, setCurrent] = useState(0);
  const currentRef = useRef(0);

  const paint = useCallback(() => {
    const track = trackRef.current;
    if (!track) return;
    const middle = track.scrollTop + track.clientHeight / 2;
    const reach = Math.max(1, track.clientHeight * 0.38);
    const weigh = (node: HTMLElement) => {
      const distance = Math.abs(node.offsetTop + node.offsetHeight / 2 - middle) / reach;
      const step = Math.min(distance, 2.4);
      node.style.opacity = String(Math.max(0.08, 1 - 0.55 * step));
      node.style.filter =
        step < 0.12 ? "" : `blur(${Math.min(5, (step - 0.12) * 2.2).toFixed(2)}px)`;
      return distance;
    };
    let nearest = 0;
    let nearestDistance = Number.POSITIVE_INFINITY;
    sectionRefs.current.forEach((node, index) => {
      if (!node) return;
      const distance = weigh(node);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = index;
      }
    });
    if (nextRef.current) weigh(nextRef.current);
    if (nearest !== currentRef.current) {
      currentRef.current = nearest;
      setCurrent(nearest);
    }
  }, []);

  const centreOn = useCallback((index: number, smooth = true) => {
    const track = trackRef.current;
    const node = sectionRefs.current[index];
    if (!track || !node) return;
    const reduced = reduceMotion();
    track.scrollTo({
      top: node.offsetTop - (track.clientHeight - node.offsetHeight) / 2,
      behavior: smooth && !reduced ? "smooth" : "auto"
    });
  }, []);

  const todayKey = days[0]?.key;
  useLayoutEffect(() => {
    centreOn(0, false);
    paint();
  }, [todayKey, centreOn, paint]);
  useLayoutEffect(() => {
    paint();
  }, [shown.length, paint]);

  const scheduled = useRef(false);
  const onScroll = () => {
    if (scheduled.current) return;
    scheduled.current = true;
    requestAnimationFrame(() => {
      scheduled.current = false;
      paint();
    });
  };

  return (
    <div className="mission-control__letters">
      <BlurSwap swapKey={status} className="mission-control__letter-status">
        {status === "failed" && (
          <span role="status">
            Couldn’t refresh.{" "}
            <button className="mission-control__retry" onClick={onRetry}>
              Retry
            </button>
          </span>
        )}
        {status === "writing" && days.length === 0 && (
          <span role="status">Arden is writing your first letter…</span>
        )}
      </BlurSwap>
      {days.length === 0 ? (
        status === "idle" && (
          <section className="mission-control__first">
            <h1>Your first letter comes {firstLetterPhrase(nextAt, now)}</h1>
          </section>
        )
      ) : (
        <div className="mission-control__gallery">
          <div
            ref={trackRef}
            className="mission-control__track"
            tabIndex={0}
            aria-label="Letters by day"
            onScroll={onScroll}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return;
              if (event.key === "ArrowDown") {
                event.preventDefault();
                centreOn(Math.min(shown.length - 1, current + 1));
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                centreOn(Math.max(0, current - 1));
              }
            }}
          >
            <div className="mission-control__track-end" aria-hidden />
            <p ref={nextRef} className="mission-control__next">
              {/* Writing replaces the next-letter line, where the new letter will
                  land, instead of a status line floating above the column. */}
              <BlurSwap swapKey={nextLine}>
                {status === "writing" ? <span role="status">{nextLine}</span> : nextLine}
              </BlurSwap>
              {status === "idle" && paused && onResume && (
                <>
                  {". "}
                  <button type="button" className="mission-control__retry" onClick={onResume}>
                    Resume
                  </button>
                </>
              )}
              {status === "idle" && !paused && onWriteNow && (
                <>
                  {". "}
                  <button type="button" className="mission-control__retry" onClick={onWriteNow}>
                    Write now
                  </button>
                </>
              )}
            </p>
            {shown.map((day, index) => (
              <section
                key={day.key}
                ref={(node) => {
                  sectionRefs.current[index] = node;
                }}
                className="mission-control__day"
                data-centre={index === current ? "" : undefined}
                onClick={(event) => {
                  if (index === current || (event.target as HTMLElement).closest("button, a"))
                    return;
                  centreOn(index);
                }}
              >
                <p className="mission-control__band">{day.label}</p>
                <DayLetters
                  letters={day.letters}
                  lead={day.key === startOf(now) ? today : undefined}
                />
              </section>
            ))}
            {newestOlder !== undefined && oldestOlder !== undefined && !showOlder && (
              <button
                type="button"
                className="mission-control__earlier"
                onClick={() => setShowOlder(true)}
              >
                Earlier, {olderCount} {olderCount === 1 ? "letter" : "letters"},{" "}
                {shortDate(new Date(oldestOlder.key))} – {shortDate(new Date(newestOlder.key))}
              </button>
            )}
            <div className="mission-control__track-end" aria-hidden />
          </div>
        </div>
      )}
    </div>
  );
}

function DayLetters({ letters, lead }: { letters: Letters; lead: ReactNode }) {
  const reducedMotion = useReducedMotionConfig() ?? false;
  return (
    <div className="mission-control__day-letters">
      {lead}
      {letters.length === 0 && !lead && (
        <p className="mission-control__quiet">No letter yet today.</p>
      )}
      <AnimatePresence initial={false}>
        {letters.map((letter) => (
          <motion.div
            key={letter.run_id}
            initial={reducedMotion ? false : TEXT_BLOCK_ENTER}
            animate={{ opacity: 1, filter: "blur(0px)", transitionEnd: { filter: "none" } }}
            transition={TEXT_SWAP_TRANSITION}
          >
            <HomeLetter letter={letter} />
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

function nextLetterLine({
  writing,
  paused,
  nextAt,
  now
}: {
  writing: boolean;
  paused: boolean;
  nextAt: string | null;
  now: Date;
}): string {
  if (writing) return "Writing a letter now…";
  if (paused) return "Letters are paused";
  const next = nextLetterFrom(nextAt, now);
  if (next === undefined) return "Next letter soon";
  return `Next letter, ${next.day === "" ? next.time : `${next.day} ${next.time}`}`;
}
