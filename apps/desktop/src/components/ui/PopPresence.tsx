import {
  Children,
  Component,
  cloneElement,
  isValidElement,
  useInsertionEffect,
  useRef,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject
} from "react";
import { AnimatePresence, useIsPresent } from "motion/react";
import { useMergedRef } from "@/hooks/useMergedRef";

interface PoppedBox {
  readonly width: number;
  readonly height: number;
  readonly top: number;
  readonly left: number;
  readonly columns: { readonly template: string; readonly gap: string } | undefined;
}

const PINNED = ["position", "width", "height", "left", "top"] as const;

/** Reads the leaving child's box before React mutates the DOM: the snapshot
 *  lifecycle is the only point where it still stands where it did. */
class PopMeasure extends Component<{
  present: boolean;
  node: RefObject<HTMLElement | null>;
  box: RefObject<PoppedBox | null>;
  children: ReactNode;
}> {
  override getSnapshotBeforeUpdate(previous: Readonly<{ present: boolean }>): null {
    const element = this.props.node.current;
    if (element && previous.present && !this.props.present) {
      const style = getComputedStyle(element);
      const parent = element.parentElement;
      const columnOwner =
        parent &&
        style.gridTemplateColumns.startsWith("subgrid") &&
        style.gridColumnStart === "1" &&
        style.gridColumnEnd === "-1"
          ? getComputedStyle(parent)
          : undefined;
      const columns =
        columnOwner &&
        (columnOwner.display === "grid" || columnOwner.display === "inline-grid") &&
        columnOwner.gridTemplateColumns !== "none" &&
        !columnOwner.gridTemplateColumns.startsWith("subgrid")
          ? {
              template: columnOwner.gridTemplateColumns,
              gap: style.columnGap === "normal" ? columnOwner.columnGap : style.columnGap
            }
          : undefined;
      this.props.box.current = {
        width: Number.parseFloat(style.width),
        height: Number.parseFloat(style.height),
        top: element.offsetTop,
        left: element.offsetLeft,
        columns
      };
    }
    return null;
  }

  override componentDidUpdate(): void {}

  override render(): ReactNode {
    return this.props.children;
  }
}

function PopChild({ children }: { children: ReactElement<{ ref?: Ref<HTMLElement> }> }) {
  const present = useIsPresent();
  const node = useRef<HTMLElement | null>(null);
  const box = useRef<PoppedBox | null>(null);
  const childRef = children.props.ref;
  const ref = useMergedRef(node, childRef);
  useInsertionEffect(() => {
    const element = node.current;
    const popped = box.current;
    if (present || !element || !popped || !popped.width || !popped.height) return;
    const { style } = element;
    style.setProperty("position", "absolute", "important");
    style.setProperty("width", `${popped.width}px`, "important");
    style.setProperty("height", `${popped.height}px`, "important");
    style.setProperty("left", `${popped.left}px`, "important");
    style.setProperty("top", `${popped.top}px`, "important");
    if (popped.columns) {
      style.setProperty("grid-template-columns", popped.columns.template, "important");
      style.setProperty("column-gap", popped.columns.gap, "important");
    }
    return () => {
      for (const property of PINNED) style.removeProperty(property);
      if (popped.columns) {
        style.removeProperty("grid-template-columns");
        style.removeProperty("column-gap");
      }
    };
  }, [present]);
  return (
    <PopMeasure present={present} node={node} box={box}>
      {cloneElement(children, { ref })}
    </PopMeasure>
  );
}

/**
 * AnimatePresence in its popLayout sense: a leaving child is taken out of flow
 * at the box it had while it animates out, and what replaces it lays out as if
 * it were gone. Motion's own popLayout pins the child with a `<style>` it adds
 * to `<head>` and removes when the exit ends, and each of those restyles the
 * whole window (two passes over ~1,200 elements per chat switch).
 */
export function PopPresence({
  children,
  initial = false
}: {
  children: ReactNode;
  initial?: boolean;
}): React.JSX.Element {
  return (
    <AnimatePresence initial={initial}>
      {Children.map(children, (child) =>
        isValidElement<{ ref?: Ref<HTMLElement> }>(child) ? (
          <PopChild key={child.key}>{child}</PopChild>
        ) : (
          child
        )
      )}
    </AnimatePresence>
  );
}
