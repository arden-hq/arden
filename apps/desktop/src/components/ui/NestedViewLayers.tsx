import { useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import { useReducedMotionConfig } from "motion/react";
import "@/components/ui/nested-views.css";
import { useResizeObserver } from "@/lib/react/observeLayout";

const LAYER_KIND_CLASS: Record<NestedLayer["kind"], string> = {
  menu: "flex flex-col gap-[var(--list-gap)]",
  "menu-form": "flex flex-col gap-[var(--list-gap)] w-59 pt-0.5 px-1 pb-1.5",
  peek: "w-full flex flex-col min-h-0 max-h-[calc(100dvh-3.5rem-var(--floating-edge))]"
};

export interface NestedLayer {
  readonly id: string;
  readonly title?: string | undefined;
  readonly kind: "menu" | "menu-form" | "peek";
  readonly content: ReactNode;
}

export function NestedViewLayers({
  activeId,
  layers
}: {
  activeId: string;
  layers: readonly NestedLayer[];
}): React.JSX.Element {
  const [size, setSize] = useState<{ width: number; height: number }>();
  const liveRef = useRef<HTMLDivElement>(null);
  const [initialId] = useState(activeId);
  const reducedMotion = useReducedMotionConfig();

  useResizeObserver(
    liveRef,
    () => {
      const node = liveRef.current;
      if (node) setSize({ width: node.offsetWidth, height: node.offsetHeight });
    },
    [activeId],
    { beforePaint: true, immediate: true }
  );

  return (
    <div
      className="nested-views__shell"
      data-reduced={reducedMotion ? "" : undefined}
      style={size ? { width: size.width, height: size.height } : undefined}
    >
      {layers.map((layer) => {
        const live = layer.id === activeId;
        return (
          <div
            key={layer.id}
            className={clsx("nested-views__layer", LAYER_KIND_CLASS[layer.kind])}
            data-nested-kind={layer.kind}
            ref={live ? liveRef : undefined}
            role={layer.title ? "group" : undefined}
            aria-label={layer.title}
            aria-hidden={live ? undefined : true}
            inert={live ? undefined : true}
            data-enter={layer.id !== initialId ? "" : undefined}
          >
            {layer.content}
          </div>
        );
      })}
    </div>
  );
}
