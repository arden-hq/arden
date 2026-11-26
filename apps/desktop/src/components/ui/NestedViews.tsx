import { afterFrames } from "@/lib/dom/schedule";
import { useCallback, useId, useRef, useState, type ComponentType, type ReactNode } from "react";
import { useReducedMotionConfig } from "motion/react";
import { ArrowLeft } from "@/components/icons";
import { ContextMenuItem } from "@/components/ui/MenuItem";
import { ICON } from "@/lib/theme/icons";
import { NestedViewLayers } from "./NestedViewLayers";
import { useFocusWhen } from "@/lib/react/useFocusWhen";
import { useMirror } from "@/lib/react/useMirror";
import { KEY } from "@/lib/dom/keys";

export interface NestedView {
  readonly id: string;
  readonly title: string;
  readonly kind: "menu" | "menu-form" | "peek";
  readonly render: (open: (id: string) => void) => ReactNode;
  readonly Head?: ComponentType<{ readonly back: () => void }> | undefined;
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
          opener.focus({ preventScroll: kind === NESTED_VIEWS_KIND.peek });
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
        if (event.key !== KEY.escape || depth === 0) return;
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
                    className="nested-views__back"
                    ref={view.id === liveId ? backRef : undefined}
                    leading={<ArrowLeft size={ICON.SM} aria-hidden />}
                    onClick={back}
                  >
                    Back
                  </ContextMenuItem>
                  <div className="arden-context-menu__separator" role="separator" />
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

const NESTED_VIEWS_KIND = { menu: "menu", peek: "peek" } as const;
type NestedViewsKind = (typeof NESTED_VIEWS_KIND)[keyof typeof NESTED_VIEWS_KIND];
