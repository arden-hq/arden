import { createContext, use, useRef, type ReactElement, type ReactNode, type Ref } from "react";
import { CSS } from "@dnd-kit/utilities";
import { useSortable } from "@dnd-kit/sortable";
import clsx from "clsx";
import { motion, useReducedMotionConfig } from "motion/react";
import { Button } from "@/components/ui/Button";
import { PressTarget } from "@/components/ui/PressTarget";
import { useScrollFade } from "@/components/ui/scrollFade";
import { MoreHorizontal } from "@/components/icons";
import { withCssVars } from "@/lib/dom/cssVars";
import { ICON } from "@/lib/theme/icons";
import { EASE_MOVE, EASE_OUT, MOTION, SPRING_LAYOUT, STAGGER } from "@/lib/motion/tokens";
import "./inset.css";
import "./plate.css";

const OPEN_KEYS: readonly string[] = ["Enter"];
const NO_KEYS: readonly string[] = [];
const GlanceArriveContext = createContext(false);

export type GlanceWeight = 1 | 2 | 3;
export type GlanceTone = "failing" | "running" | undefined;

function tileToneClass(tone: GlanceTone): string {
  if (tone === "failing") return "bg-bad-soft hover:bg-bad-line";
  if (tone === "running") {
    return "bg-[color-mix(in_oklab,var(--accent)_9%,var(--paper))] hover:bg-[color-mix(in_oklab,var(--accent)_12%,var(--paper))]";
  }
  return "bg-surface-soft hover:bg-[color-mix(in_oklab,var(--ink)_6%,var(--paper))]";
}

const GLANCE_LINK_CLASS =
  "text-inherit font-[inherit] underline decoration-line-strong underline-offset-[3px] cursor-pointer transition-[text-decoration-color] duration-[var(--motion-snap)] ease-[var(--smooth-out)] hover:decoration-current focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)] focus-visible:rounded-mark group-[]/caption:decoration-transparent group-hover/tile:group-[]/caption:decoration-line-strong hover:group-[]/caption:decoration-current group-[]/cell:line-clamp-2 group-[]/cell:max-w-full group-[]/cell:text-ink-soft group-[]/cell:decoration-transparent group-[]/cell:text-balance group-hover/cell:decoration-line-strong group-[]/create:inline group-[]/create:text-ink group-[]/create:line-clamp-none group-[]/create:decoration-line-strong group-[]/create:[i_&]:decoration-transparent group-[]/create:[i_&]:text-muted group-hover/create:[i_&]:decoration-line-strong hover:group-[]/create:[i_&]:text-ink hover:group-[]/create:[i_&]:decoration-current";

const GLANCE_CELL_CLASS =
  "group/cell flex flex-col items-start gap-0.5 min-w-0 text-muted text-sm leading-[var(--leading-label)] text-left transition-colors duration-[var(--motion-snap)] ease-[var(--smooth-out)] hover:bg-surface-soft [&_i]:mt-auto [&_i]:max-w-full [&_i]:truncate [&_i]:text-xs [&_i]:leading-[var(--leading-metadata)] [&_i]:not-italic [&_i]:text-whisper";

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
    <section
      ref={ref}
      className='w-full max-w-320 h-full box-border overflow-x-hidden overflow-y-auto [.board-shell-content[data-sidebar-hidden="true"]_&]:pt-[var(--shell-titlebar-height)]'
      data-inset="home-page"
      aria-label={label}
    >
      {children}
    </section>
  );
}

export function GlanceBar({ children }: { children: ReactNode }): ReactElement {
  return (
    <div className="mx-1 mt-0 mb-2.5 text-sm leading-[var(--leading-body)] text-whisper [&_button]:font-[inherit] [&_button]:text-muted [&_button]:py-0.5 [&_button]:px-0 [&_button]:rounded-mark [&_button]:cursor-default [&_button:hover]:text-ink [&_button:focus-visible]:outline-none [&_button:focus-visible]:shadow-[var(--focus-ring)]">
      {children}
    </div>
  );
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
    <GlanceArriveContext value={arrive}>
      <div
        ref={ref}
        className="group/board flex flex-col gap-1.5"
        data-calm={calm ? "" : undefined}
        data-arrive={arrive ? "" : undefined}
      >
        {children}
      </div>
    </GlanceArriveContext>
  );
}

export function GlanceRow({ kind, children }: { kind: string; children: ReactNode }): ReactElement {
  return (
    <div
      className="grid grid-cols-12 auto-rows-[minmax(72px,auto)] items-stretch gap-1.5"
      data-kind={kind}
    >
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
  const arrive = use(GlanceArriveContext);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging, isOver, active } =
    useSortable({ id });
  const isTarget = isOver && active != null && String(active.id) !== id;
  return (
    <motion.div
      layout={reduced ? false : "position"}
      initial={arrive && !reduced ? { opacity: 0, y: 6 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{
        layout: SPRING_LAYOUT,
        opacity: { duration: MOTION.sheet, ease: EASE_OUT, delay: index * STAGGER.row },
        y: { duration: MOTION.sheet, ease: EASE_OUT, delay: index * STAGGER.row }
      }}
      className="grid min-w-0"
      style={{ gridColumn: `span ${cols}`, gridRow: rowSpan > 1 ? `span ${rowSpan}` : undefined }}
    >
      <PressTarget
        ref={setNodeRef}
        data-tile={id}
        data-weight={weight}
        data-tone={tone}
        data-dragging={isDragging ? "" : undefined}
        data-target={isTarget ? "" : undefined}
        className={clsx(
          "group/tile relative flex h-full min-w-0 flex-col cursor-grab touch-none select-none transition-[background-color,transform,box-shadow] duration-[var(--motion-snap)] ease-[var(--smooth-out)] data-[target]:outline-2 data-[target]:outline-dashed data-[target]:outline-[color-mix(in_oklab,var(--ink)_40%,transparent)] data-[target]:-outline-offset-2 data-[dragging]:z-[3] data-[dragging]:cursor-grabbing data-[dragging]:shadow-[0_18px_40px_-18px_var(--shade-45),0_0_0_1px_var(--edge-strong)] data-[dragging]:scale-[1.02] data-[gone]:transition-[opacity,transform] data-[gone]:opacity-0 data-[gone]:scale-[0.97]",
          weight === 3 ? "rounded-inner" : "rounded-card",
          tileToneClass(tone)
        )}
        data-reveal-scope
        style={withCssVars({
          "--tile-pad-block": weight === 3 ? "22px" : "var(--space-4)",
          "--tile-pad-block-end": weight === 3 ? "var(--space-6)" : "var(--space-4)",
          "--tile-pad-inline": weight === 3 ? "26px" : "18px",
          ...(tone === "failing" ? { "--reveal": 1, "--reveal-events": "auto" } : {}),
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
    <div
      className='flex flex-col items-start w-full h-full box-border rounded-[inherit] overflow-hidden min-w-0 group-data-[tone="failing"]/tile:pb-[calc(var(--tile-pad-block-end)+var(--control-size-sm)+var(--space-4))]'
      data-inset="home-tile"
    >
      {children}
    </div>
  );
}

export function GlanceMid({ children }: { children: ReactNode }): ReactElement {
  return (
    <span className='flex flex-col gap-0.5 items-start w-full min-w-0 group-data-[weight="3"]/tile:my-auto group-data-[weight="3"]/tile:pt-4.5 group-data-[weight="3"]/tile:pb-5.5 group-data-[weight="2"]/tile:mt-3.5 group-data-[weight="1"]/tile:mt-2'>
      {children}
    </span>
  );
}

export function GlanceNumeral({ children }: { children: ReactNode }): ReactElement {
  return (
    <span className='flex items-baseline gap-2.5 text-ink tabular-nums tracking-[var(--tracking-heading)] [&_b]:font-[inherit] [&_b]:inline-block [&_i]:font-normal [&_i]:text-[var(--text-lede)] [&_i]:leading-none [&_i]:not-italic [&_i]:text-muted [&_i]:tracking-normal group-data-[weight="3"]/tile:font-medium group-data-[weight="3"]/tile:text-7xl group-data-[weight="3"]/tile:leading-[var(--leading-display-title)] group-data-[weight="2"]/tile:font-medium group-data-[weight="2"]/tile:text-5xl group-data-[weight="2"]/tile:leading-[var(--leading-display-title)] group-data-[calm]/board:group-data-[weight="2"]/tile:text-6xl group-data-[weight="1"]/tile:font-medium group-data-[weight="1"]/tile:text-lg group-data-[weight="1"]/tile:leading-[var(--leading-title)] group-data-[weight="1"]/tile:gap-1.5 group-data-[weight="1"]/tile:[&_i]:text-sm group-data-[tone="failing"]/tile:text-bad'>
      {children}
    </span>
  );
}

export function GlanceDigits({ value }: { value: string }): ReactElement {
  const reduced = useReducedMotionConfig() === true;
  return (
    <motion.b
      key={value}
      initial={reduced ? false : { opacity: 0, y: "0.18em" }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: MOTION.sheet, ease: EASE_MOVE }}
    >
      {value}
    </motion.b>
  );
}

export function GlanceCaption({ children }: { children: ReactNode }): ReactElement {
  return (
    <span className='group/caption flex flex-col items-start gap-px max-w-full min-w-0 mt-1.5 font-medium text-[var(--text-lede)] leading-[var(--leading-subsection)] text-ink group-data-[weight="3"]/tile:text-lg group-data-[weight="3"]/tile:mt-2.5 group-data-[weight="1"]/tile:mt-0'>
      {children}
    </span>
  );
}

export function GlanceLine({
  title,
  children
}: {
  title?: string | undefined;
  children: ReactNode;
}): ReactElement {
  return (
    <span className="block" title={title}>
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
    <span
      className='max-w-full truncate text-sm leading-[var(--leading-body)] tabular-nums text-muted transition-opacity duration-[var(--motion-snap)] ease-[var(--smooth-out)] group-not-data-[tone="failing"]/tile:opacity-[calc(1-var(--reveal,0))] group-data-[weight="1"]/tile:opacity-100 group-data-[weight="1"]/tile:max-w-[calc(100%-var(--reveal,0)*92px)] group-data-[weight="2"]/tile:opacity-100 group-data-[weight="2"]/tile:max-w-[calc(100%-var(--reveal,0)*92px)]'
      title={title}
    >
      {children}
    </span>
  );
}

export function GlanceExtra({ children }: { children: ReactNode }): ReactElement {
  return (
    <span className='flex flex-col gap-0.5 mt-auto pt-3 max-w-[64ch] w-full min-w-0 text-sm leading-[var(--leading-body)] text-whisper [&>span]:min-w-0 [&>span]:max-w-full [&>span]:truncate group-data-[tone="failing"]/tile:pb-1'>
      {children}
    </span>
  );
}

export function GlanceActions({ children }: { children: ReactNode }): ReactElement {
  return (
    <span
      className='absolute left-[var(--tile-pad-inline)] bottom-[var(--tile-pad-block-end)] flex gap-2 opacity-[var(--reveal,0)] [pointer-events:var(--reveal-events,none)] translate-y-[calc((1-var(--reveal,0))*3px)] [transition:opacity_var(--motion-snap)_var(--smooth-out)_var(--reveal-delay,0ms),transform_var(--motion-snap)_var(--smooth-out)_var(--reveal-delay,0ms)] group-data-[weight="1"]/tile:left-auto group-data-[weight="1"]/tile:right-[var(--tile-pad-inline)] group-data-[weight="2"]/tile:left-auto group-data-[weight="2"]/tile:right-[var(--tile-pad-inline)]'
      data-tile-actions
    >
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
    <span className="absolute top-2.5 right-2.5" data-reveal>
      <Button
        iconOnly
        size="2xs"
        iconTone="faint"
        aria-label="Tile options"
        aria-haspopup="menu"
        aria-expanded={expanded}
        onClick={onOpen}
      >
        <MoreHorizontal size={ICON.SM} />
      </Button>
    </span>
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
    <a
      href={href}
      className={GLANCE_LINK_CLASS}
      onClick={(event) => {
        event.preventDefault();
        onPress();
      }}
    >
      {children}
    </a>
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
    <button type="button" className={`${GLANCE_LINK_CLASS} p-0 text-left`} onClick={onPress}>
      {children}
    </button>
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
    <button
      type="button"
      className="text-sm leading-[var(--leading-subsection)] text-whisper p-0 cursor-pointer hover:text-ink"
      onClick={onPress}
    >
      {children}
    </button>
  );
}

export function GlanceCellsLabel({ children }: { children: ReactNode }): ReactElement {
  return (
    <div className="mt-4 mx-1 mb-1.5 font-medium text-xs leading-[var(--leading-title)] text-whisper">
      {children}
    </div>
  );
}

export function GlanceCells({ children }: { children: ReactNode }): ReactElement {
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-1.5">{children}</div>
  );
}

export function GlanceCell({ children }: { children: ReactNode }): ReactElement {
  return (
    <span className={GLANCE_CELL_CLASS} data-plate="cell">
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
    <button
      type="button"
      className="flex flex-col items-center justify-center gap-0.5 min-w-0 text-whisper text-sm leading-[var(--leading-label)] text-left bg-transparent shadow-[inset_0_0_0_1px_var(--line)] cursor-default transition-colors duration-[var(--motion-snap)] ease-[var(--smooth-out)] hover:bg-surface-soft"
      data-plate="cell"
      onClick={onPress}
    >
      {children}
    </button>
  );
}

export function GlanceCreateCell({ children }: { children: ReactNode }): ReactElement {
  return (
    <span className={`${GLANCE_CELL_CLASS} group/create`} data-plate="cell">
      {children}
    </span>
  );
}
