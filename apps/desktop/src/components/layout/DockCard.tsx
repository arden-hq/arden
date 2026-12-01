import { useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { useAfterFrames } from "@/lib/react/useFrames";
import { useExitDeadline } from "@/lib/motion/presence";
import { MOTION } from "@/lib/motion/tokens";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useFocusWhen } from "@/lib/react/useFocusWhen";
import { useLatest } from "@/lib/react/useLatest";
import "./dock-card.css";

function dockCardRoomHeight(height: number, open: boolean): string | number {
  return open ? `calc(${height}px + var(--space-2))` : 0;
}

function placeDockCard({
  slot,
  card,
  form,
  layers
}: {
  slot: HTMLElement;
  card: HTMLElement;
  form: HTMLElement;
  layers: readonly (HTMLElement | null)[];
}): number {
  const room = slot.getBoundingClientRect().height;
  const cardBox = card.getBoundingClientRect();
  const formBox = form.getBoundingClientRect();
  const cardHeight = cardBox.height;
  const shown = Math.min(cardHeight, room);
  for (const layer of layers) {
    if (!layer) continue;
    const [cardBlob, formBlob] = layer.children;
    const left = layer.getBoundingClientRect().left;
    if (cardBlob instanceof HTMLElement)
      Object.assign(cardBlob.style, {
        left: `${cardBox.left - left}px`,
        width: `${cardBox.width}px`,
        top: "0px",
        height: `${shown}px`
      });
    if (formBlob instanceof HTMLElement)
      Object.assign(formBlob.style, {
        left: `${formBox.left - left}px`,
        width: `${formBox.width}px`,
        top: `${room}px`,
        height: `${formBox.height}px`
      });
  }
  card.style.clipPath = `inset(0 0 ${cardHeight - shown}px 0)`;
  return cardHeight;
}

export function DockCard({
  landings,
  composer,
  docked,
  arrive,
  label,
  onGone,
  pager,
  children
}: {
  landings: number;
  composer: RefObject<HTMLFormElement | null>;
  docked: boolean;
  arrive: DockCardArrive;
  label: string;
  onGone: () => void;
  pager: ReactNode;
  children: ReactNode;
}): React.JSX.Element {
  const slotRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const shadowRef = useRef<HTMLDivElement>(null);
  const gooRef = useRef<HTMLDivElement>(null);
  const filter = `ask-goo-${useId().replace(/[^a-z0-9]/gi, "")}`;
  const [height, setHeight] = useState(0);
  const [risen, setRisen] = useState(arrive === "snap");
  const [snap, setSnap] = useState(arrive === "snap");
  const [settled, setSettled] = useState(arrive === "snap");
  if (!docked && settled) setSettled(false);
  const exit = useExitDeadline(docked, !docked, MOTION.base, onGone);
  const open = docked && risen;
  const openRef = useLatest(open);
  const placeRef = useRef<(() => void) | undefined>(undefined);

  useAfterLayout(() => {
    let teardown: (() => void) | undefined;
    let live = true;
    const begin = () => {
      const slot = slotRef.current;
      const card = cardRef.current;
      const form = composer.current;
      if (live && slot && card && form) teardown = dock(slot, card, form);
    };
    const dock = (slot: HTMLDivElement, card: HTMLElement, form: HTMLFormElement) => {
      const layers = [shadowRef.current, gooRef.current];
      const place = () => {
        if (openRef.current)
          slot.style.height = String(dockCardRoomHeight(card.getBoundingClientRect().height, true));
        setHeight(placeDockCard({ slot, card, form, layers }));
      };
      place();
      placeRef.current = place;
      const ro = new ResizeObserver(place);
      ro.observe(slot);
      ro.observe(card);
      ro.observe(form);
      const wrap = slot.parentElement;
      wrap?.setAttribute("data-ask-dock", "");
      return () => {
        placeRef.current = undefined;
        ro.disconnect();
        wrap?.removeAttribute("data-ask-dock");
      };
    };
    if (composer.current) begin();
    else queueMicrotask(begin);
    return () => {
      live = false;
      teardown?.();
    };
  }, [composer]);

  useAfterFrames(() => {
    setRisen(true);
    setSnap(false);
  }, 1);

  useFocusWhen(landings !== 0, () => cardRef.current?.focus({ preventScroll: true }), {
    restartOn: [landings]
  });

  useAfterLayout(() => {
    placeRef.current?.();
  });
  return (
    <>
      <svg className="absolute size-0" width="0" height="0" aria-hidden>
        <filter id={filter} x="-10%" y="-10%" width="120%" height="120%">
          <feGaussianBlur in="SourceGraphic" stdDeviation="4" />
          <feColorMatrix mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -11" />
        </filter>
      </svg>
      <div
        ref={shadowRef}
        className="absolute inset-0 z-[var(--z-base)] pointer-events-none [&>div]:absolute [&>div]:top-0 [&>div]:rounded-panel [&>div]:shadow-[var(--shadow-3-outer)]"
        aria-hidden
      >
        <div />
        <div />
      </div>
      <div
        ref={gooRef}
        className="ask-dock__fill absolute inset-0 z-[var(--z-base)] pointer-events-none [&>div]:absolute [&>div]:top-0 [&>div]:rounded-panel [&>div]:bg-[var(--card)]"
        data-settled={(settled && open) || undefined}
        style={settled && open ? undefined : { filter: `url(#${filter})` }}
        aria-hidden
      >
        <div />
        <div />
      </div>
      <div
        ref={slotRef}
        className="ask-dock"
        data-open={open || undefined}
        data-snap={snap || undefined}
        data-settled={settled || undefined}
        style={{ height: dockCardRoomHeight(height, open) }}
        onTransitionEnd={(event) => {
          if (event.target !== event.currentTarget) return;
          if (docked) setSettled(true);
          else exit.onExitComplete();
        }}
      >
        <section
          ref={cardRef}
          className="ask-dock__card"
          aria-label={label}
          tabIndex={-1}
          data-paged={pager ? "" : undefined}
        >
          {pager}
          {children}
        </section>
      </div>
    </>
  );
}

type DockCardArrive = "snap" | "slide";
