import { useOncePerFrame } from "@/lib/react/useFrames";
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode
} from "react";
import clsx from "clsx";
import { SkeletonGroup } from "@/components/ui/Skeleton";
import { useLatest } from "@/lib/react/useLatest";
import { withCssVars } from "@/lib/dom/cssVars";
import {
  clamp,
  formatSliderValue,
  measureSlider,
  sliderMarkerCovered,
  type SliderUnit,
  type SliderMetrics,
  snapSliderInput
} from "@/components/ui/sliderGeometry";
import { CORNER } from "@/components/layout/corners";
import { haptic } from "@/lib/desktop/haptics";
import { useAfterLayout, useResizeObserver } from "@/lib/react/observeLayout";

type SliderScale =
  | {
      readonly min: number;
      readonly max: number;
      readonly step?: number;
      readonly unit: SliderUnit;
      readonly stops?: never;
    }
  | {
      readonly stops: readonly string[];
      readonly min?: never;
      readonly max?: never;
      readonly step?: never;
      readonly unit?: never;
    };

type SliderProps = SliderScale & {
  readonly label: string;
  readonly value: number;
  readonly onChange: (value: number) => void;
  readonly onPreview?: (value: number) => void;
  readonly disabled?: boolean;
  readonly readout?: SliderPropsReadout;
};

type SliderPropsReadout = "inside" | "caller";

const MAX_DOTS = 10;

interface Gesture {
  readonly pointerId: number;
  readonly startX: number;
  readonly left: number;
  readonly inset: number;
  readonly travel: number;
  dragging: boolean;
}

type Outcome = "commit" | "cancel";

export function Slider(props: SliderProps): ReactNode {
  const { label, value, onChange, disabled = false, readout = "inside" } = props;
  const stops = props.stops;
  const min = stops ? 0 : props.min;
  const max = stops ? Math.max(0, stops.length - 1) : props.max;
  const step = stops ? 1 : (props.step ?? 1);
  const safeStep = Number.isFinite(step) && step > 0 ? step : 1;
  const unit = props.unit;
  const format = useCallback(
    (next: number) =>
      stops ? (stops[Math.round(next)] ?? "") : formatSliderValue(next, unit ?? "count"),
    [stops, unit]
  );
  const bounded = clamp(value, min, max);
  const editable = !stops && !disabled && readout === "inside";

  const rootRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const readoutRef = useRef<HTMLSpanElement>(null);
  const valueRef = useRef<HTMLElement | null>(null);
  const setValueNode = useCallback((node: HTMLElement | null) => {
    valueRef.current = node;
  }, []);
  const dotsRef = useRef<HTMLSpanElement>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const metricsRef = useRef<SliderMetrics>({
    width: 0,
    travelInset: 0,
    textInset: 0,
    textWidth: 0,
    clearance: 0
  });
  const shownRef = useRef<{ ratio: number; value: number; covered: boolean } | null>(null);
  const latestValue = useLatest(bounded);
  const latestOnChange = useLatest(onChange);
  const latestOnPreview = useLatest(props.onPreview);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const editAnsweredRef = useRef(false);

  const dots = useMemo(() => {
    const count = Math.round((max - min) / safeStep);
    if (count < 1 || count > MAX_DOTS) return [];
    return Array.from({ length: count + 1 }, (_, index) => ({
      value: snapSliderInput(min + index * safeStep, min, max, safeStep),
      ratio: index / count
    }));
  }, [max, min, safeStep]);

  const ratioOf = useCallback(
    (next: number) => (max === min ? 0 : (clamp(next, min, max) - min) / (max - min)),
    [max, min]
  );

  const paint = useCallback(
    (position: number, shown: number) => {
      const root = rootRef.current;
      const bar = barRef.current;
      if (!root || !bar) return;
      const ratio = ratioOf(position);
      const last = shownRef.current;
      if (last?.ratio !== ratio) root.style.setProperty("--slider-ratio", String(ratio));
      if (last?.value !== shown) {
        const text = format(shown);
        bar.setAttribute("aria-valuenow", String(shown));
        bar.setAttribute("aria-valuetext", text);
        if (valueRef.current) valueRef.current.textContent = text;
        dotsRef.current?.querySelectorAll<HTMLElement>(".arden-slider__dot").forEach((dot) => {
          dot.toggleAttribute("data-current", Number(dot.dataset.value) === shown);
        });
      }
      const covered = readout === "inside" && sliderMarkerCovered(ratio, metricsRef.current);
      if (last?.covered !== covered) root.toggleAttribute("data-covered", covered);
      shownRef.current = { ratio, value: shown, covered };
    },
    [format, ratioOf, readout]
  );
  const settleInstant = useOncePerFrame(() => rootRef.current?.classList.remove("is-instant"));
  const reconcile = useOncePerFrame(() => {
    if (!gestureRef.current) paint(latestValue.current, latestValue.current);
  });

  const measure = useCallback((): boolean => {
    const root = rootRef.current;
    if (!root) return false;
    const previous = metricsRef.current.width;
    metricsRef.current = measureSlider(root, readoutRef.current);
    dotsRef.current?.querySelectorAll<HTMLElement>(".arden-slider__dot").forEach((dot) => {
      const covered =
        readout === "inside" && sliderMarkerCovered(Number(dot.dataset.ratio), metricsRef.current);
      dot.toggleAttribute("data-covered", covered);
    });
    const shown = shownRef.current;
    if (shown) {
      const covered = readout === "inside" && sliderMarkerCovered(shown.ratio, metricsRef.current);
      if (covered !== shown.covered) {
        root.toggleAttribute("data-covered", covered);
        shownRef.current = { ...shown, covered };
      }
    }
    return previous !== metricsRef.current.width;
  }, [readout]);

  useAfterLayout(() => {
    if (gestureRef.current) return;
    paint(bounded, bounded);
  }, [bounded, paint]);

  useAfterLayout(() => {
    measure();
    shownRef.current = null;
    paint(latestValue.current, latestValue.current);
    return settleInstant.cancel;
  }, [editing, editable, latestValue, measure, paint]);
  useResizeObserver(
    () => (rootRef.current ? [rootRef.current, readoutRef.current] : []),
    () => {
      const root = rootRef.current;
      if (!root || !measure()) return;
      root.classList.add("is-instant");
      settleInstant.request();
    },
    [editing, editable, latestValue, measure, paint],
    { beforePaint: true }
  );

  const commit = (next: number) => {
    paint(next, next);
    if (next !== latestValue.current) latestOnChange.current(next);
    reconcile.request();
  };

  const valueAt = (gesture: Gesture, clientX: number): number => {
    const ratio =
      gesture.travel > 0 ? (clientX - gesture.left - gesture.inset) / gesture.travel : 0;
    return min + clamp(ratio, 0, 1) * (max - min);
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const bar = event.currentTarget;
    if (disabled || (event.pointerType === "mouse" && event.button !== 0)) return;
    event.preventDefault();
    bar.focus({ preventScroll: true });
    bar.setPointerCapture(event.pointerId);
    const rect = bar.getBoundingClientRect();
    const scale = metricsRef.current.width > 0 ? rect.width / metricsRef.current.width : 1;
    const inset = metricsRef.current.travelInset * scale;
    const gesture: Gesture = {
      pointerId: event.pointerId,
      startX: event.clientX,
      left: rect.left,
      inset,
      travel: Math.max(0, rect.width - inset * 2),
      dragging: false
    };
    gestureRef.current = gesture;
    const next = snapSliderInput(valueAt(gesture, event.clientX), min, max, safeStep);
    if (dots.length > 0 && next !== latestValue.current) haptic("alignment");
    paint(next, next);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    if (!gesture.dragging) {
      if (Math.abs(event.clientX - gesture.startX) < DRAG_THRESHOLD_PX) return;
      gesture.dragging = true;
      rootRef.current?.classList.add("is-dragging");
    }
    const raw = valueAt(gesture, event.clientX);
    const stop = snapSliderInput(raw, min, max, safeStep);
    const previous = shownRef.current?.value;
    paint(raw, stop);
    if (stop !== previous) {
      if (dots.length > 0) haptic("alignment");
      latestOnPreview.current?.(stop);
    }
  };

  const finishPointer = (event: PointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    gestureRef.current = null;
    rootRef.current?.classList.remove("is-dragging");
    commit(shownRef.current?.value ?? latestValue.current);
  };

  const beginEdit = () => {
    if (!editable) return;
    editAnsweredRef.current = false;
    setDraft(String(latestValue.current));
    setEditing(true);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const current = shownRef.current?.value ?? latestValue.current;
    const page = Math.max(safeStep, Math.round((max - min) / 10 / safeStep) * safeStep);
    const arrow = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key];
    const paging = { PageUp: 1, PageDown: -1 }[event.key];
    let next: number | undefined;
    if (arrow !== undefined) {
      next = snapSliderInput(
        current + arrow * safeStep * (event.shiftKey ? 10 : 1),
        min,
        max,
        safeStep
      );
    } else if (paging !== undefined) {
      next = snapSliderInput(current + paging * page, min, max, safeStep);
    } else if (event.key === "Home") next = min;
    else if (event.key === "End") next = max;
    else if (event.key === "Enter" && editable) {
      event.preventDefault();
      beginEdit();
      return;
    }
    if (next === undefined) return;
    event.preventDefault();
    commit(next);
  };

  const finishEdit = (outcome: Outcome, refocus: boolean) => {
    if (editAnsweredRef.current) return;
    editAnsweredRef.current = true;
    if (outcome === "commit") {
      const parsed = Number.parseFloat(draft.replace(/[^\d.-]/g, ""));
      if (draft.trim() && Number.isFinite(parsed)) commit(Math.round(clamp(parsed, min, max)));
    }
    setEditing(false);
    if (refocus) barRef.current?.focus({ preventScroll: true });
  };

  const valueNode = (): ReactNode => {
    const valueBase =
      "p-0 border-0 outline-none bg-transparent type-[inherit] text-[length:var(--text-label)] font-medium tabular-nums leading-none whitespace-nowrap text-right";
    if (editing) {
      return (
        <input
          className={`arden-slider__number ${valueBase} w-18 text-ink pointer-events-auto [appearance:textfield]`}
          type="number"
          inputMode="numeric"
          value={draft}
          min={min}
          max={max}
          step={safeStep}
          aria-label={`Edit ${label}`}
          autoFocus
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => finishEdit("commit", false)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter") {
              event.preventDefault();
              finishEdit("commit", true);
            } else if (event.key === "Escape") {
              event.preventDefault();
              finishEdit("cancel", true);
            }
          }}
        />
      );
    }
    if (!editable) return <span ref={setValueNode} className={`${valueBase} text-ink-soft`} />;
    return (
      <button
        ref={setValueNode}
        type="button"
        tabIndex={-1}
        className={`${valueBase} text-ink-soft pointer-events-auto cursor-text focus-visible:shadow-none`}
        aria-label={`Edit ${label}`}
        onClick={beginEdit}
      />
    );
  };

  return (
    <div
      ref={rootRef}
      {...CORNER.control}
      className={clsx(
        "arden-slider group/slider relative @container flex-none h-[var(--control-size-md)] rounded-control",
        disabled && "is-disabled opacity-[var(--opacity-disabled)] pointer-events-none"
      )}
    >
      <div
        ref={barRef}
        className="group/bar absolute inset-0 overflow-hidden [contain:layout_paint] rounded-[inherit] bg-[light-dark(var(--panel-soft),var(--well))] shadow-[inset_0_0_0_1px_light-dark(color-mix(in_oklab,var(--ink)_6%,transparent),transparent)] cursor-default touch-none select-none outline-none focus-visible:shadow-[var(--focus-ring)] group-has-[.arden-slider\_\_number:focus]/slider:shadow-[var(--focus-ring)]"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={bounded}
        aria-valuetext={format(bounded)}
        aria-disabled={disabled || undefined}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishPointer}
        onPointerCancel={finishPointer}
        onLostPointerCapture={finishPointer}
        onKeyDown={handleKeyDown}
      >
        <span
          className="absolute inset-y-0.5 left-0.5 w-[calc(var(--slider-at)+0.8125rem-0.125rem)] bg-[var(--control-selected-bg)] shadow-[inset_0_0_0_1px_light-dark(color-mix(in_oklab,var(--ink)_10%,transparent),transparent)] pointer-events-none transition-[width] duration-[var(--motion-base)] ease-[var(--smooth-out)] group-[.is-dragging]/slider:transition-none group-[.is-instant]/slider:transition-none"
          {...CORNER.fill}
          aria-hidden="true"
        />
        {dots.length > 0 && (
          <span ref={dotsRef} className="absolute inset-0 pointer-events-none" aria-hidden="true">
            {dots.map((dot) => (
              <span
                key={dot.value}
                className="arden-slider__dot absolute top-1/2 left-[calc(var(--slider-travel-inset)+var(--slider-dot)*(100cqw-2*var(--slider-travel-inset)))] size-0.75 rounded-full bg-[var(--control-edge)] -translate-x-1/2 -translate-y-1/2 data-[current]:invisible data-[covered]:invisible"
                data-value={dot.value}
                data-ratio={dot.ratio}
                style={withCssVars({ "--slider-dot": dot.ratio })}
              />
            ))}
          </span>
        )}
        <span
          className="absolute top-1/2 left-0 w-0.75 h-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[color-mix(in_oklab,var(--ink)_70%,transparent)] [transform:translateX(var(--slider-at))] pointer-events-none transition-[transform,scale,opacity] duration-[var(--motion-base)] ease-[var(--smooth-out)] group-hover/bar:scale-y-[1.1667] group-[.is-dragging]/slider:scale-y-[1.1667] group-data-[covered]/slider:opacity-0 group-[.is-dragging]/slider:transition-[scale,opacity] group-[.is-dragging]/slider:duration-[var(--motion-snap)] group-[.is-instant]/slider:transition-[scale,opacity] group-[.is-instant]/slider:duration-[var(--motion-snap)]"
          aria-hidden="true"
        />
      </div>
      {readout === "inside" && (
        <span
          ref={readoutRef}
          className="absolute top-1/2 right-[var(--slider-text-inset)] flex -translate-y-1/2 pointer-events-none"
        >
          {valueNode()}
        </span>
      )}
    </div>
  );
}

const DRAG_THRESHOLD_PX = 3;

export function SliderSkeleton(): ReactNode {
  return (
    <SkeletonGroup className="inline-block align-middle flex-none w-[var(--bar-width)] max-w-full h-[var(--control-size-md)] rounded-control overflow-hidden">
      <span className="skeleton block size-full" />
    </SkeletonGroup>
  );
}
