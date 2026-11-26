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
import { useAfterLayout, useResizeObserver } from "@/lib/react/observeLayout";
import { POINTER_TYPE } from "@/lib/desktop/bridgeValues";
import { KEY } from "@/lib/dom/keys";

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

const SLIDER_PROPS_READOUT = { inside: "inside", caller: "caller" } as const;
type SliderPropsReadout = (typeof SLIDER_PROPS_READOUT)[keyof typeof SLIDER_PROPS_READOUT];

const MAX_DOTS = 10;

interface Gesture {
  readonly pointerId: number;
  readonly startX: number;
  readonly left: number;
  readonly inset: number;
  readonly travel: number;
  dragging: boolean;
}

const OUTCOME = { commit: "commit", cancel: "cancel" } as const;
type Outcome = (typeof OUTCOME)[keyof typeof OUTCOME];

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
  const editable = !stops && !disabled && readout === SLIDER_PROPS_READOUT.inside;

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
      const covered =
        readout === SLIDER_PROPS_READOUT.inside && sliderMarkerCovered(ratio, metricsRef.current);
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
        readout === SLIDER_PROPS_READOUT.inside &&
        sliderMarkerCovered(Number(dot.dataset.ratio), metricsRef.current);
      dot.toggleAttribute("data-covered", covered);
    });
    const shown = shownRef.current;
    if (shown) {
      const covered =
        readout === SLIDER_PROPS_READOUT.inside &&
        sliderMarkerCovered(shown.ratio, metricsRef.current);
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
    if (disabled || (event.pointerType === POINTER_TYPE.mouse && event.button !== 0)) return;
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
    if (stop !== previous) latestOnPreview.current?.(stop);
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
    } else if (event.key === KEY.home) next = min;
    else if (event.key === KEY.end) next = max;
    else if (event.key === KEY.enter && editable) {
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
    if (outcome === OUTCOME.commit) {
      const parsed = Number.parseFloat(draft.replace(/[^\d.-]/g, ""));
      if (draft.trim() && Number.isFinite(parsed)) commit(Math.round(clamp(parsed, min, max)));
    }
    setEditing(false);
    if (refocus) barRef.current?.focus({ preventScroll: true });
  };

  const valueNode = (): ReactNode => {
    if (editing) {
      return (
        <input
          className="arden-slider__number"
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
            if (event.key === KEY.enter) {
              event.preventDefault();
              finishEdit("commit", true);
            } else if (event.key === KEY.escape) {
              event.preventDefault();
              finishEdit("cancel", true);
            }
          }}
        />
      );
    }
    if (!editable) return <span ref={setValueNode} className="arden-slider__value" />;
    return (
      <button
        ref={setValueNode}
        type="button"
        tabIndex={-1}
        className="arden-slider__value"
        aria-label={`Edit ${label}`}
        onClick={beginEdit}
      />
    );
  };

  return (
    <div
      ref={rootRef}
      {...CORNER.control}
      className={clsx("arden-slider", disabled && "is-disabled")}
    >
      <div
        ref={barRef}
        className="arden-slider__bar"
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
        <span className="arden-slider__fill" {...CORNER.fill} aria-hidden="true" />
        {dots.length > 0 && (
          <span ref={dotsRef} className="arden-slider__dots" aria-hidden="true">
            {dots.map((dot) => (
              <span
                key={dot.value}
                className="arden-slider__dot"
                data-value={dot.value}
                data-ratio={dot.ratio}
                style={withCssVars({ "--slider-dot": dot.ratio })}
              />
            ))}
          </span>
        )}
        <span className="arden-slider__marker" aria-hidden="true" />
      </div>
      {readout === SLIDER_PROPS_READOUT.inside && (
        <span ref={readoutRef} className="arden-slider__readout">
          {valueNode()}
        </span>
      )}
    </div>
  );
}

const DRAG_THRESHOLD_PX = 3;

export function SliderSkeleton(): ReactNode {
  return (
    <SkeletonGroup className="arden-slider-skeleton">
      <span className="skeleton" />
    </SkeletonGroup>
  );
}
