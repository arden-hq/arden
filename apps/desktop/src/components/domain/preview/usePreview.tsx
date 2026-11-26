import { useId, useMemo, useRef, useState, type FocusEvent, type ReactNode } from "react";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { PreviewCard, type PreviewCitation } from "./PreviewCard";
import { cachedPreview, loadPreview, PreviewMissing, type PreviewResult } from "./previewSources";
import { opensBeforeRead, type PreviewKind, type PreviewTarget } from "./previewTarget";
import { useHoverPeek } from "./useHoverPeek";
import { useTruncatedWithin } from "@/hooks/useTruncated";
import { useMergedRef } from "@/hooks/useMergedRef";
import { useEventListener } from "@/lib/react/useEventListener";
import { useMirror } from "@/lib/react/useMirror";
import "./preview.css";
import {
  PREVIEW_PHASE_KIND,
  type PreviewPhase
} from "@/components/domain/preview/PreviewCardValues";
import { KEY } from "@/lib/dom/keys";

interface PreviewOptions {
  readonly label: ReactNode;
  readonly revealTruncatedLabel?: boolean;
  readonly side?: "block" | "inline";
  readonly warm?: () => void;
  readonly citations?: readonly PreviewCitation[];
}

interface TriggerProps {
  readonly ref: (element: HTMLElement | null) => void;
  readonly "aria-describedby": string | undefined;
  readonly "data-preview": PreviewKind | undefined;
  readonly onMouseEnter: () => void;
  readonly onMouseLeave: () => void;
  readonly onFocus: (event: FocusEvent<HTMLElement>) => void;
  readonly onBlur: (event: FocusEvent<HTMLElement>) => void;
  readonly onPointerDown: () => void;
  readonly onClickCapture: () => void;
}

interface Preview {
  readonly triggerProps: TriggerProps | Pick<TriggerProps, "ref"> | Record<string, never>;
  readonly card: ReactNode;
}

export function usePreview(target: PreviewTarget | undefined, options: PreviewOptions): Preview {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [labelRef, wholeLabel] = useTruncatedWithin<HTMLElement>(options.label);
  const triggerRef = useMergedRef(setElement, options.revealTruncatedLabel ? labelRef : undefined);
  const anchor = useMemo(() => ({ current: element }), [element]);
  const id = useId();
  const generation = useRef(0);
  const [phase, setPhase] = useState<PreviewPhase>({ kind: PREVIEW_PHASE_KIND.loading });
  const settle = (result: PreviewResult) =>
    setPhase(
      result === undefined
        ? { kind: PREVIEW_PHASE_KIND.none }
        : { kind: PREVIEW_PHASE_KIND.ready, data: result }
    );
  const hover = useHoverPeek(() => {
    options.warm?.();
    if (target === undefined) return;
    const gen = ++generation.current;
    const cached = cachedPreview(target);
    if (cached !== undefined) {
      settle(cached.result);
      return;
    }
    setPhase({ kind: PREVIEW_PHASE_KIND.loading });
    loadPreview(target).then(
      (result) => generation.current === gen && settle(result),
      (error: unknown) =>
        generation.current === gen &&
        setPhase({ kind: error instanceof PreviewMissing ? "missing" : "error" })
    );
  });
  const previewable =
    target !== undefined &&
    phase.kind !== PREVIEW_PHASE_KIND.none &&
    (phase.kind !== PREVIEW_PHASE_KIND.loading || opensBeforeRead(target.kind));
  const labelHint = options.revealTruncatedLabel === true && wholeLabel !== null;
  const open = hover.open && (previewable || labelHint);
  const nothing = hover.open && phase.kind === PREVIEW_PHASE_KIND.none && !labelHint;
  useMirror(
    nothing,
    (empty) => {
      if (empty) hover.dismiss();
    },
    { restartOn: [hover] }
  );
  useEventListener(
    document,
    "keydown",
    (event) => {
      if (event.key === KEY.escape) hover.close();
    },
    { enabled: open }
  );
  if (target === undefined && !options.revealTruncatedLabel)
    return { triggerProps: {}, card: null };
  if (target === undefined && !labelHint) return { triggerProps: { ref: triggerRef }, card: null };
  const triggerProps: TriggerProps = {
    ref: triggerRef,
    "aria-describedby": open ? id : undefined,
    "data-preview": target?.kind,
    onMouseEnter: () => hover.show(),
    onMouseLeave: hover.scheduleHide,
    onFocus: (event) => {
      if (event.target === event.currentTarget && event.currentTarget.matches(":focus-visible"))
        hover.show({ now: true });
    },
    onBlur: (event) => {
      if (
        !(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
      )
        hover.scheduleHide();
    },
    onPointerDown: hover.close,
    onClickCapture: hover.close
  };
  const card = (
    <AnchoredPopover
      open={open}
      onClose={hover.close}
      anchor={anchor}
      id={id}
      role="tooltip"
      side={options.side ?? "block"}
      instant={hover.instant}
      leaveInstantly={hover.leaveInstantly}
      passive
      className="object-preview"
      closeOnScroll
      onMouseEnter={hover.cancelHide}
      onMouseLeave={hover.scheduleHide}
    >
      <div className="object-preview__body" data-preview-phase={phase.kind}>
        {open && previewable && target !== undefined && (
          <PreviewCard
            kind={target.kind}
            label={options.label}
            phase={phase}
            citations={options.citations}
          />
        )}
        {open && labelHint && <p className="object-preview__written-label">{wholeLabel}</p>}
      </div>
    </AnchoredPopover>
  );
  return { triggerProps, card };
}
