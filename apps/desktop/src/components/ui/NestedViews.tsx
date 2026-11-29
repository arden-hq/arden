import { afterFrames } from "@/lib/dom/schedule";
import { useCallback, useId, useRef, useState, type ComponentType, type ReactNode } from "react";
import clsx from "clsx";
import { useReducedMotionConfig } from "motion/react";
import { ArrowLeft } from "@/components/icons";
import { ContextMenuItem } from "@/components/ui/MenuItem";
import { ICON } from "@/lib/theme/icons";
import { useResizeObserver } from "@/lib/react/observeLayout";
import { useFocusWhen } from "@/lib/react/useFocusWhen";
import { useMirror } from "@/lib/react/useMirror";

const LAYER_KIND_CLASS: Record<NestedView["kind"], string> = {
  menu: "w-max flex flex-col gap-[var(--list-gap)]",
  "menu-form": "flex flex-col gap-[var(--list-gap)] w-59 pt-0.5 px-1 pb-1.5",
  peek: "w-full flex flex-col min-h-0 max-h-[calc(100dvh-3.5rem-var(--floating-edge))]"
};

export interface NestedView {
  readonly id: string;
  readonly title: string;
  readonly kind: "menu" | "menu-form" | "peek";
  readonly render: (open: (id: string) => void) => ReactNode;
  readonly Head?: ComponentType<{ readonly back: () => void }> | undefined;
}

function NestedViewLayers({
  activeId,
  layers
}: {
  activeId: string;
  layers: readonly {
    readonly id: string;
    readonly title?: string | undefined;
    readonly kind: NestedView["kind"];
    readonly content: ReactNode;
  }[];
}) {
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
      className={clsx(
        "relative overflow-clip [overflow-clip-margin:4px] transition-[width,height] ease-out",
        reducedMotion
          ? "duration-[var(--motion-reduced)]"
          : "duration-panel motion-reduce:duration-[var(--motion-reduced)]"
      )}
      data-reduced={reducedMotion ? "" : undefined}
      style={size ? { width: size.width, height: size.height } : undefined}
    >
      {layers.map((layer) => {
        const live = layer.id === activeId;
        const enter = layer.id !== initialId;
        return (
          <div
            key={layer.id}
            className={clsx(
              "nested-views__layer relative [.arden-context-menu_&]:min-w-[calc(10rem-2*var(--row-inset))] transition-[opacity,filter] ease-[var(--motion-text-swap-ease)] aria-[hidden]:absolute aria-[hidden]:top-0 aria-[hidden]:start-0 aria-[hidden]:opacity-0 aria-[hidden]:blur-[var(--motion-blur-content-swap)] aria-[hidden]:pointer-events-none motion-reduce:aria-[hidden]:blur-none",
              reducedMotion
                ? "duration-[var(--motion-reduced)] aria-[hidden]:blur-none"
                : "duration-[var(--motion-sheet)] motion-reduce:duration-[var(--motion-reduced)]",
              enter &&
                !reducedMotion &&
                "motion-safe:starting:opacity-0 motion-safe:starting:blur-[var(--motion-blur-content-swap)]",
              LAYER_KIND_CLASS[layer.kind]
            )}
            data-nested-kind={layer.kind}
            ref={live ? liveRef : undefined}
            role={layer.title ? "group" : undefined}
            aria-label={layer.title}
            aria-hidden={live ? undefined : true}
            inert={live ? undefined : true}
            data-enter={enter ? "" : undefined}
          >
            {layer.content}
          </div>
        );
      })}
    </div>
  );
}

export function NestedViews({
  children,
  views,
  kind = "menu",
  onDepthChange
}: {
  children: (open: (id: string) => void) => ReactNode;
  views: readonly NestedView[];
  kind?: NestedViewsKind;
  onDepthChange?: (depth: number) => void;
}): React.JSX.Element {
  const [stack, setStack] = useState<readonly string[]>([]);
  const backRef = useRef<HTMLButtonElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const reducedMotion = useReducedMotionConfig();
  const rootId = useId();
  const depth = stack.length;
  const liveId = depth > 0 ? stack[depth - 1] : null;

  const open = useCallback((id: string) => setStack((below) => [...below, id]), []);

  const back = useCallback(() => {
    const leaving = stack[stack.length - 1];
    setStack(stack.slice(0, -1));
    afterFrames(1, () => {
      for (const opener of rootRef.current?.querySelectorAll<HTMLElement>("[data-nested-opener]") ??
        []) {
        if (opener.dataset["nestedOpener"] === leaving) {
          opener.focus({ preventScroll: kind === "peek" });
          break;
        }
      }
    });
  }, [kind, stack]);

  useMirror(depth, (nested) => onDepthChange?.(nested), { restartOn: [onDepthChange] });

  useFocusWhen(
    Boolean(liveId),
    () => {
      if (backRef.current) {
        backRef.current.focus();
        return;
      }
      const marked = [
        ...(rootRef.current?.querySelectorAll<HTMLElement>("[data-nested-back]") ?? [])
      ];
      marked.find((element) => element.closest("[inert]") === null)?.focus();
    },
    { restartOn: [liveId] }
  );

  return (
    <div
      ref={rootRef}
      className="nested-views"
      data-depth={depth}
      data-reduced={reducedMotion ? "" : undefined}
      data-escape-scope={depth > 0 ? "" : undefined}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || depth === 0) return;
        event.stopPropagation();
        event.preventDefault();
        back();
      }}
    >
      <NestedViewLayers
        activeId={liveId ?? rootId}
        layers={[
          { id: rootId, kind, content: children(open) },
          ...views.map((view) => ({
            id: view.id,
            title: view.title,
            kind: view.kind,
            content:
              view.Head === undefined ? (
                <>
                  <ContextMenuItem
                    className={clsx(
                      "[&>:first-child]:transition-transform [&>:first-child]:duration-fast [&>:first-child]:ease-out",
                      !reducedMotion &&
                        "[&:is(:hover,:focus-visible)>:first-child]:translate-x-[calc(-1*var(--motion-distance-subtle))] motion-reduce:[&:is(:hover,:focus-visible)>:first-child]:translate-x-0"
                    )}
                    ref={view.id === liveId ? backRef : undefined}
                    leading={<ArrowLeft size={ICON.SM} aria-hidden />}
                    onClick={back}
                  >
                    Back
                  </ContextMenuItem>
                  <div
                    className="flex-none h-0 mt-[calc(-1*var(--list-gap))] border-0 bg-none"
                    role="separator"
                  />
                  {view.render(open)}
                </>
              ) : (
                <>
                  <view.Head back={back} />
                  {view.render(open)}
                </>
              )
          }))
        ]}
      />
    </div>
  );
}

type NestedViewsKind = "menu" | "peek";
