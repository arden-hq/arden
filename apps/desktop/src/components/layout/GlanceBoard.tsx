import { useRef, type ReactElement, type ReactNode, type Ref } from "react";
import { CSS } from "@dnd-kit/utilities";
import { useSortable } from "@dnd-kit/sortable";
import { motion } from "motion/react";
import { ActionLink } from "@/components/ui/ActionLink";
import { Button } from "@/components/ui/Button";
import { PressTarget } from "@/components/ui/PressTarget";
import { useScrollFade } from "@/components/ui/scrollFade";
import { MoreHorizontal } from "@/components/icons";
import { withCssVars } from "@/lib/dom/cssVars";
import { KEY } from "@/lib/dom/keys";
import { ICON } from "@/lib/theme/icons";
import { SPRING_LAYOUT } from "@/lib/motion/tokens";
import "./inset.css";
import "./plate.css";
import "./glance-board.css";

const OPEN_KEYS: readonly string[] = [KEY.enter];
const NO_KEYS: readonly string[] = [];

export type GlanceWeight = 1 | 2 | 3;
export type GlanceTone = "failing" | "running" | undefined;

export function GlancePage({
  label,
  children
}: {
  label: string;
  children: ReactNode;
}): ReactElement {
  const ref = useRef<HTMLElement>(null);
  useScrollFade(ref, true);
  return (
    <section ref={ref} className="glance-page" data-inset="home-page" aria-label={label}>
      {children}
    </section>
  );
}

export function GlanceBar({ children }: { children: ReactNode }): ReactElement {
  return <div className="glance-bar">{children}</div>;
}

export function GlanceBoard({
  ref,
  calm,
  arrive,
  children
}: {
  ref?: Ref<HTMLDivElement>;
  calm: boolean;
  arrive: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      ref={ref}
      className="glance-board"
      data-calm={calm ? "" : undefined}
      data-arrive={arrive ? "" : undefined}
    >
      {children}
    </div>
  );
}

export function GlanceRow({ kind, children }: { kind: string; children: ReactNode }): ReactElement {
  return (
    <div className="glance-board__row" data-kind={kind}>
      {children}
    </div>
  );
}

export function GlanceTile({
  id,
  index,
  weight,
  tone,
  cols,
  rowSpan,
  reduced,
  onOpen,
  children
}: {
  id: string;
  index: number;
  weight: GlanceWeight;
  tone: GlanceTone;
  cols: number;
  rowSpan: number;
  reduced: boolean;
  onOpen: () => void;
  children: ReactNode;
}): ReactElement {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging, isOver, active } =
    useSortable({ id });
  const isTarget = isOver && active != null && String(active.id) !== id;
  return (
    <motion.div
      layout={reduced ? false : "position"}
      transition={SPRING_LAYOUT}
      className="glance-board__slot"
      style={{ gridColumn: `span ${cols}`, gridRow: rowSpan > 1 ? `span ${rowSpan}` : undefined }}
    >
      <PressTarget
        ref={setNodeRef}
        data-tile={id}
        data-weight={weight}
        data-tone={tone}
        data-dragging={isDragging ? "" : undefined}
        data-target={isTarget ? "" : undefined}
        className="glance-tile"
        data-reveal-scope
        style={withCssVars({
          "--i": index,
          transform: CSS.Translate.toString(transform),
          transition
        })}
        onPress={(event) => {
          if ((event.target as HTMLElement).closest("a, button")) return;
          onOpen();
        }}
        {...attributes}
        {...listeners}
        keys={isDragging ? NO_KEYS : OPEN_KEYS}
      >
        {children}
      </PressTarget>
    </motion.div>
  );
}

export function GlanceBody({ children }: { children: ReactNode }): ReactElement {
  return (
    <div className="glance-tile__body" data-inset="home-tile">
      {children}
    </div>
  );
}

export function GlanceMid({ children }: { children: ReactNode }): ReactElement {
  return <span className="glance-tile__mid">{children}</span>;
}

export function GlanceNumeral({ children }: { children: ReactNode }): ReactElement {
  return <span className="glance-tile__numeral">{children}</span>;
}

export function GlanceDigits({ value }: { value: string }): ReactElement {
  return (
    <b key={value} className="glance-tile__digits">
      {value}
    </b>
  );
}

export function GlanceCaption({ children }: { children: ReactNode }): ReactElement {
  return <span className="glance-tile__caption">{children}</span>;
}

export function GlanceLine({
  title,
  children
}: {
  title?: string | undefined;
  children: ReactNode;
}): ReactElement {
  return (
    <span className="glance-tile__line" title={title}>
      {children}
    </span>
  );
}

export function GlanceSub({
  title,
  children
}: {
  title?: string | undefined;
  children: ReactNode;
}): ReactElement {
  return (
    <span className="glance-tile__sub" title={title}>
      {children}
    </span>
  );
}

export function GlanceExtra({ children }: { children: ReactNode }): ReactElement {
  return <span className="glance-tile__extra">{children}</span>;
}

export function GlanceActions({ children }: { children: ReactNode }): ReactElement {
  return (
    <span className="glance-tile__actions" data-tile-actions>
      {children}
    </span>
  );
}

export function GlanceMore({
  expanded,
  onOpen
}: {
  expanded: boolean;
  onOpen: (event: React.MouseEvent<HTMLElement>) => void;
}): ReactElement {
  return (
    <Button
      iconOnly
      size="2xs"
      iconTone="faint"
      className="glance-tile__more"
      data-reveal
      aria-label="Tile options"
      aria-haspopup="menu"
      aria-expanded={expanded}
      onClick={onOpen}
    >
      <MoreHorizontal size={ICON.SM} />
    </Button>
  );
}

export function GlanceLink({
  href,
  onPress,
  children
}: {
  href: string;
  onPress: () => void;
  children: ReactNode;
}): ReactElement {
  return (
    <ActionLink href={href} className="glance-link" onPress={onPress}>
      {children}
    </ActionLink>
  );
}

export function GlanceButtonLink({
  onPress,
  children
}: {
  onPress: () => void;
  children: ReactNode;
}): ReactElement {
  return (
    <Button variant="bare" className="glance-link" onClick={onPress}>
      {children}
    </Button>
  );
}

export function GlanceNamesToggle({
  onPress,
  children
}: {
  onPress: () => void;
  children: ReactNode;
}): ReactElement {
  return (
    <Button variant="bare" className="glance-names-toggle" onClick={onPress}>
      {children}
    </Button>
  );
}

export function GlanceCellsLabel({ children }: { children: ReactNode }): ReactElement {
  return <div className="glance-cells__label">{children}</div>;
}

export function GlanceCells({ children }: { children: ReactNode }): ReactElement {
  return <div className="glance-cells">{children}</div>;
}

export function GlanceCell({ children }: { children: ReactNode }): ReactElement {
  return (
    <span className="glance-cell" data-plate="cell">
      {children}
    </span>
  );
}

export function GlanceHiddenCell({
  onPress,
  children
}: {
  onPress: () => void;
  children: ReactNode;
}): ReactElement {
  return (
    <Button
      variant="bare"
      className="glance-cell glance-cell--hidden"
      data-plate="cell"
      onClick={onPress}
    >
      {children}
    </Button>
  );
}

export function GlanceCreateCell({ children }: { children: ReactNode }): ReactElement {
  return (
    <span className="glance-cell glance-cell--create" data-plate="cell">
      {children}
    </span>
  );
}
