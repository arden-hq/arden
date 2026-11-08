import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useReducedMotionConfig } from "motion/react";
import "@/components/ui/nested-views.css";
import "@/components/layout/navigation.css";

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
}) {
  const [size, setSize] = useState<{ width: number; height: number }>();
  const liveRef = useRef<HTMLDivElement>(null);
  const [initialId] = useState(activeId);
  const reducedMotion = useReducedMotionConfig();

  useLayoutEffect(() => {
    const node = liveRef.current;
    if (!node) return;
    const measure = () => setSize({ width: node.offsetWidth, height: node.offsetHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [activeId]);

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
            className="nested-views__layer"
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
