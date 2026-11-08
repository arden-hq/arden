import { useLayoutEffect, useRef } from "react";
import { autoUpdate } from "@floating-ui/dom";
import { useLatest } from "@/lib/react/useLatest";

export type AnchorViewportChange =
  | { readonly kind: "resize" }
  | { readonly kind: "scroll"; readonly target: EventTarget | null };

export function useReanchor(options: {
  readonly active: boolean;
  readonly onReposition: () => void;
  readonly observe?: () => readonly (Element | null)[];
  readonly anchor?: () => Element | null;
  readonly onViewportChange?: (change: AnchorViewportChange) => "reposition" | "ignore";
}): void {
  const latest = useLatest(options);
  const binding = useRef<
    | {
        readonly elements: readonly Element[];
        readonly stop: () => void;
      }
    | undefined
  >(undefined);

  useLayoutEffect(() => {
    const anchor = options.anchor?.() ?? null;
    const elements = [anchor, ...(options.observe?.() ?? [])].filter((element) => element !== null);
    const current = binding.current;
    if (!options.active) {
      current?.stop();
      binding.current = undefined;
      return;
    }
    if (
      current &&
      current.elements.length === elements.length &&
      current.elements.every((element, index) => element === elements[index])
    )
      return;
    current?.stop();
    let frame: number | undefined;
    const run = () => latest.current.onReposition();
    const schedule = () => {
      if (frame !== undefined) return;
      frame = window.requestAnimationFrame(() => {
        frame = undefined;
        run();
      });
    };
    const viewport = (change: AnchorViewportChange) => {
      if (latest.current.onViewportChange?.(change) === "ignore") return;
      schedule();
    };
    const resize = () => viewport({ kind: "resize" });
    const scroll = (event: Event) => viewport({ kind: "scroll", target: event.target });
    window.addEventListener("resize", resize);
    window.addEventListener("scroll", scroll, true);
    const observer = new ResizeObserver(schedule);
    for (const element of elements) observer.observe(element);
    const stopMovement = anchor
      ? autoUpdate(anchor, null, schedule, {
          ancestorScroll: false,
          ancestorResize: false,
          elementResize: false
        })
      : undefined;
    binding.current = {
      elements,
      stop: () => {
        if (frame !== undefined) window.cancelAnimationFrame(frame);
        window.removeEventListener("resize", resize);
        window.removeEventListener("scroll", scroll, true);
        observer.disconnect();
        stopMovement?.();
      }
    };
    run();
  });
  useLayoutEffect(
    () => () => {
      binding.current?.stop();
      binding.current = undefined;
    },
    []
  );
}
