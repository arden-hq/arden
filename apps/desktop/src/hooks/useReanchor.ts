import { oncePerFrame } from "@/lib/dom/schedule";
import { autoUpdate } from "@floating-ui/dom";
import { useLatest } from "@/lib/react/useLatest";
import { useElementBinding } from "@/lib/react/observeLayout";

type ViewportChangeResponse = "ignore" | "reposition";

type AnchorViewportChange =
  | { readonly kind: "resize" }
  | {
      readonly kind: "scroll";
      readonly target: EventTarget | null;
    };

export function useReanchor(options: {
  readonly active: boolean;
  readonly onReposition: () => void;
  readonly observe?: () => readonly (Element | null)[];
  readonly anchor?: () => Element | null;
  readonly onViewportChange?: (change: AnchorViewportChange) => ViewportChangeResponse;
}): void {
  const latest = useLatest(options);
  useElementBinding(
    () => [options.anchor?.() ?? null, ...(options.observe?.() ?? [])],
    (elements) => {
      const anchor = latest.current.anchor?.() ?? null;
      const run = () => latest.current.onReposition();
      const frame = oncePerFrame(run);
      const schedule = frame.request;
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
      run();
      return () => {
        frame.cancel();
        window.removeEventListener("resize", resize);
        window.removeEventListener("scroll", scroll, true);
        observer.disconnect();
        stopMovement?.();
      };
    },
    undefined,
    { enabled: options.active, beforePaint: true }
  );
}
