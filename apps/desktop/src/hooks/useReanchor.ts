import { oncePerFrame } from "@/lib/dom/schedule";
import { autoUpdate } from "@floating-ui/dom";
import { useLatest } from "@/lib/react/useLatest";
import { useElementBinding } from "@/lib/react/observeLayout";

const VIEWPORT_CHANGE_RESPONSE = { ignore: "ignore", reposition: "reposition" } as const;

type ViewportChangeResponse =
  (typeof VIEWPORT_CHANGE_RESPONSE)[keyof typeof VIEWPORT_CHANGE_RESPONSE];

export const ANCHOR_VIEWPORT_CHANGE_KIND = {
  resize: "resize",
  scroll: "scroll"
} as const;

type AnchorViewportChange =
  | { readonly kind: typeof ANCHOR_VIEWPORT_CHANGE_KIND.resize }
  | {
      readonly kind: typeof ANCHOR_VIEWPORT_CHANGE_KIND.scroll;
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
        if (latest.current.onViewportChange?.(change) === VIEWPORT_CHANGE_RESPONSE.ignore) return;
        schedule();
      };
      const resize = () => viewport({ kind: ANCHOR_VIEWPORT_CHANGE_KIND.resize });
      const scroll = (event: Event) =>
        viewport({ kind: ANCHOR_VIEWPORT_CHANGE_KIND.scroll, target: event.target });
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
