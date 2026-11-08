import { upperFirst } from "@arden-hq/std/text";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import { MoreHorizontal } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import { readStored, writeStored } from "@/lib/data/storage";
import { isRecord } from "@arden-hq/std/json";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DndContext, closestCenter, type DragEndEvent, type Modifier } from "@dnd-kit/core";
import { SortableContext, rectSwappingStrategy, useSortable } from "@dnd-kit/sortable";
import { useReorderSensors } from "@/hooks/useReorderSensors";
import { CSS } from "@dnd-kit/utilities";
import { LayoutGroup, motion } from "motion/react";
import type { Automation } from "@/api/types";
import { automationState, type CreateAutomationInput } from "@arden-hq/protocol/automations";
import { Button } from "@/components/ui/Button";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import { inlineLabel } from "@/lib/markdown/inlineMarkup";
import {
  deriveHome,
  dueLine,
  HEADLINE_WIDTH,
  packRows,
  runsLine,
  runningFor,
  sinceLabel,
  startOfToday,
  triggerLine,
  type HomeTag,
  type HomeTile
} from "@/features/automations/lib/home";
import { lastCompletedLine } from "@/domain/automation/agentRun";
import { headline } from "@/domain/automation/automationOutcome";
import { formatRelativeFromNow } from "@/lib/format/format";
import { SPRING_LAYOUT } from "@/lib/motion/tokens";
import { withCssVars } from "@/lib/dom/cssVars";
import "./automations-home.css";
import { clampToBounds } from "@/features/automations/components/homeBounds";
import { useScrollFade } from "@/components/ui/scrollFade";
import { reduceMotion } from "@/lib/motion/reduceMotion";
import { StatusMark } from "@/components/ui/StatusMark";
import type { StatusTone } from "@/lib/theme/statusTone";
import { startVisiblePoll } from "@/lib/dom/visiblePoll";

const LAYOUT_KEY = "arden.desktop.automations.home.layout";
const SEEN_KEY = "arden.desktop.automations.home.seen";

interface Layout {
  readonly order: ReadonlyArray<HomeTag>;
  readonly hide: ReadonlyArray<HomeTag>;
  readonly sizes: Partial<Record<HomeTag, 1 | 2 | 3>>;
}

interface Seen {
  readonly at: number;
  readonly before: number | null;
}

function readJson<T>(key: string): Partial<T> {
  return readStored(key, (value) => (isRecord(value) ? (value as Partial<T>) : undefined)) ?? {};
}

function readLayout(): Layout {
  const stored = readJson<Layout>(LAYOUT_KEY);
  const sizes: Partial<Record<HomeTag, 1 | 2 | 3>> = {};
  if (stored.sizes && typeof stored.sizes === "object") {
    for (const [k, v] of Object.entries(stored.sizes))
      if (isTag(k) && (v === 1 || v === 2 || v === 3)) sizes[k] = v;
  }
  return {
    order: Array.isArray(stored.order) ? stored.order.filter(isTag) : [],
    hide: Array.isArray(stored.hide) ? stored.hide.filter(isTag) : [],
    sizes
  };
}

function readSeen(now: number): Seen {
  const stored = readJson<Seen>(SEEN_KEY);
  const at =
    typeof stored.at === "number" && Number.isFinite(stored.at) ? stored.at : startOfToday(now);
  const before =
    typeof stored.before === "number" && Number.isFinite(stored.before) ? stored.before : null;
  return { at, before };
}

const TAGS: ReadonlyArray<HomeTag> = ["failing", "needs", "next", "new", "now", "still"];
const isTag = (x: unknown): x is HomeTag =>
  typeof x === "string" && (TAGS as ReadonlyArray<string>).includes(x);

const TAG_WORD: Record<HomeTag, string> = {
  failing: "Still failing",
  needs: "Asking",
  next: "Next",
  new: "New",
  now: "Now",
  still: "Still"
};

const latestBlocked = (a: Automation): boolean => automationState(a) === "blocked";

function tagWord(tile: HomeTile): string {
  return tile.tag === "failing" && latestBlocked(tile.automation) ? "Blocked" : TAG_WORD[tile.tag];
}

type TileTone = "failing" | "running" | undefined;

const TILE_TONE: Record<HomeTag, TileTone> = {
  failing: "failing",
  needs: "failing",
  next: undefined,
  new: undefined,
  now: "running",
  still: undefined
};

const TILE_STATUS_TONE: Record<NonNullable<TileTone> | "calm", StatusTone> = {
  failing: "bad",
  running: "accent",
  calm: "quiet"
};

type TileLink = (a: Automation, label?: string, open?: () => void) => ReactNode;

function tileSub(
  tile: HomeTile,
  {
    now,
    link,
    onOpenChannel,
    onOpenLatestRun
  }: {
    now: number;
    link: TileLink;
    onOpenChannel: (sessionId: string) => void;
    onOpenLatestRun: (taskId: string) => void;
  }
): ReactNode {
  const a = tile.automation;
  const chat = a.chat;
  switch (tile.tag) {
    case "needs": {
      const request = a.waiting_on === "connection" ? "connection required" : "approval required";
      return (
        <span className="automation-home__sub">
          {chat ? link(a, request, () => onOpenChannel(chat.session_id)) : "open to continue"}
        </span>
      );
    }
    case "failing":
      return (
        <span className="automation-home__sub">
          {/* The error is the latest attempt; the date is the last
              success — two facts, said apart (I-28). */}
          {link(a, latestBlocked(a) ? "the reason" : "the error", () => onOpenLatestRun(a.task_id))}
          {`, ${lastCompletedLine(a) ?? "no success yet"}`}
        </span>
      );
    case "next":
      return (
        <span className="automation-home__sub" title={triggerLine(a)}>
          {dueLine(a.next_run_at as string, now)}
        </span>
      );
    case "now":
      return (
        <span className="automation-home__sub">
          {/* A system automation's chat stays hidden. */}
          {chat && a.system === null
            ? link(a, runningFor(a, now), () => onOpenChannel(chat.session_id))
            : runningFor(a, now)}
        </span>
      );
    case "still":
      return <span className="automation-home__sub">never run</span>;
    case "new":
      return null;
  }
}

function Headline({ markdown }: { markdown: string }) {
  return <InlineMarkup text={headline(markdown)} max={HEADLINE_WIDTH} />;
}

function tileExtra(tile: HomeTile, cols: number): ReactNode {
  const a = tile.automation;
  switch (tile.tag) {
    case "failing":
      if (cols < 8) return null;
      return (
        <span className="automation-home__extra">
          {a.recent_statuses.length ? <span>Last runs: {runsLine(a.recent_statuses)}</span> : null}
          {a.last_result ? (
            <span>
              {/* A blocked run's own headline already opens with "Blocked:". */}
              {latestBlocked(a) ? null : "failed, "}
              <Headline markdown={a.last_result} />
            </span>
          ) : null}
          <span>{triggerLine(a)}</span>
        </span>
      );
    case "next":
      if (cols < 6) return null;
      return (
        <span className="automation-home__extra">
          {a.last_run_at ? (
            <span>
              {upperFirst(lastCompletedLine(a) ?? "")}
              {a.last_result && automationState(a) !== "failed" ? (
                <>
                  {", "}
                  <Headline markdown={a.last_result} />
                </>
              ) : null}
            </span>
          ) : null}
          {automationState(a) === "failed" ? (
            <span>
              Latest attempt failed
              {a.last_result ? (
                <>
                  {", "}
                  <Headline markdown={a.last_result} />
                </>
              ) : null}
            </span>
          ) : null}
        </span>
      );
    case "still":
      if (cols < 6) return null;
      return (
        <span className="automation-home__extra">
          <span>
            made {formatRelativeFromNow(a.created_at)}, {triggerLine(a)}
            {a.next_run_at ? `, due ${formatRelativeFromNow(a.next_run_at)}` : ""}
          </span>
        </span>
      );
    case "now":
      if (cols < 6) return null;
      return (
        <span className="automation-home__extra">
          <span>
            {triggerLine(a)}
            {a.last_run_at ? `, ${lastCompletedLine(a)}` : ""}
          </span>
        </span>
      );
    case "needs":
    case "new":
      return null;
  }
}

function tileActions(
  tile: HomeTile,
  {
    onRunNow,
    onToggle
  }: { onRunNow: (automation: Automation) => void; onToggle: (automation: Automation) => void }
): ReactNode {
  const a = tile.automation;
  switch (tile.tag) {
    case "failing":
      return (
        <span className="automation-home__actions" data-tile-actions>
          {a.manual_run && (
            <Button variant="primary" size="sm" onClick={() => onRunNow(a)}>
              Run now
            </Button>
          )}
          {/* The toggle resumes a paused automation, so its label follows the state. */}
          <Button size="sm" onClick={() => onToggle(a)}>
            {a.enabled ? "Pause automation" : "Resume automation"}
          </Button>
        </span>
      );
    case "next":
    case "still":
      if (!a.manual_run) return null;
      return (
        <span className="automation-home__actions" data-tile-actions>
          <Button size="sm" onClick={() => onRunNow(a)}>
            Run now
          </Button>
        </span>
      );
    case "needs":
    case "new":
    case "now":
      return null;
  }
}

const tileKey = (t: HomeTile): string =>
  ["needs", "now", "still"].includes(t.tag) ? `${t.tag}:${t.automation.task_id}` : t.tag;

export function AutomationsHome({
  automations,
  onSelect,
  onOpenLatestRun,
  onOpenChannel,
  onRunNow,
  onToggle,
  onNew,
  onBrowseTemplates
}: {
  automations: ReadonlyArray<Automation>;
  onSelect: (taskId: string) => void;
  onOpenLatestRun: (taskId: string) => void;
  onOpenChannel: (sessionId: string) => void;
  onRunNow: (automation: Automation) => void;
  onToggle: (automation: Automation) => void;
  onNew: (preset: CreateAutomationInput | null) => void;
  onBrowseTemplates: () => void;
}) {
  const homeRef = useRef<HTMLElement>(null);
  useScrollFade(homeRef, true);
  const [showAllNew, setShowAllNew] = useState(false);
  const [layout, setLayout] = useState<Layout>(readLayout);
  const [seen, setSeen] = useState<Seen>(() => readSeen(Date.now()));
  const [tileMenu, setTileMenu] = useState<{
    tag: HomeTile["tag"];
    at: MenuAt;
  } | null>(null);
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60_000));
  const now = minute * 60_000;

  const model = useMemo(() => deriveHome(automations, seen.at, now), [automations, seen.at, now]);
  const calm = !model.tiles.some((t) => t.tag === "failing");

  const visible = useMemo(() => {
    const hidden = new Set(layout.hide);
    let tiles = model.tiles.filter((t) => !hidden.has(t.tag));
    if (layout.order.length) {
      const rank = (t: HomeTile) => {
        const i = layout.order.indexOf(t.tag);
        return i < 0 ? 99 : i;
      };
      tiles = [...tiles].sort((a, b) => rank(a) - rank(b));
    }
    return tiles.map((t) => {
      const chosen = layout.sizes[t.tag];
      if (chosen) return { ...t, weight: chosen };
      return calm && t.weight === 3 ? { ...t, weight: 2 as const } : t;
    });
  }, [calm, layout, model.tiles]);
  const rows = useMemo(() => packRows(visible), [visible]);

  const persistLayout = useCallback((next: Layout) => {
    setLayout(next);
    writeStored(LAYOUT_KEY, next);
  }, []);
  const persistSeen = useCallback((next: Seen) => {
    setSeen(next);
    writeStored(SEEN_KEY, next);
  }, []);

  useEffect(() => {
    return startVisiblePoll({
      run: () => {
        const m = Math.floor(Date.now() / 60_000);
        setMinute((current) => (current === m ? current : m));
      },
      everyMs: 5_000,
      runNow: false
    });
  }, []);

  const gridRef = useRef<HTMLDivElement>(null);
  const reduced = reduceMotion();
  const arrived = useRef(false);
  useEffect(() => {
    arrived.current = true;
  }, []);
  const sensors = useReorderSensors();
  const stayInGrid = useCallback<Modifier>(({ transform, draggingNodeRect }) => {
    const bounds = gridRef.current?.getBoundingClientRect();
    if (!bounds || !draggingNodeRect) return transform;
    return { ...transform, ...clampToBounds(transform, draggingNodeRect, bounds) };
  }, []);
  const keys = useMemo(() => visible.map(tileKey), [visible]);
  const onDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const from = keys.indexOf(String(active.id));
    const to = keys.indexOf(String(over.id));
    const a = visible[from];
    const b = visible[to];
    if (a === undefined || b === undefined) return;
    const next = [...keys];
    next[from] = tileKey(b);
    next[to] = tileKey(a);
    const order = Array.from(new Set(next.map((k) => k.split(":")[0] as HomeTag)));
    const sizes =
      a.weight === b.weight
        ? layout.sizes
        : { ...layout.sizes, [a.tag]: b.weight, [b.tag]: a.weight };
    persistLayout({ ...layout, order, sizes });
  };

  const markSeen = () => {
    const stamp = Date.now();
    if (seen.before != null && seen.at > seen.before) {
      persistSeen({ at: seen.before, before: null });
      return;
    }
    const fresh = gridRef.current?.querySelector<HTMLElement>('[data-tile="new"]');
    if (fresh && !reduced) {
      fresh.classList.add("automation-home__tile--gone");
      window.setTimeout(() => persistSeen({ at: stamp, before: seen.at }), 170);
    } else {
      persistSeen({ at: stamp, before: seen.at });
    }
  };
  const showingWasNew = seen.before != null && seen.at > seen.before;
  const customised =
    layout.order.length > 0 || layout.hide.length > 0 || Object.keys(layout.sizes).length > 0;

  const link = (a: Automation, label?: string, open?: () => void) => (
    <a
      href={`arden:automation/${encodeURIComponent(a.automation_ref ?? a.task_id)}`}
      className="automation-home__link"
      onClick={(event) => {
        event.preventDefault();
        if (open) open();
        else onSelect(a.task_id);
      }}
    >
      {label ?? a.name}
    </a>
  );

  return (
    <>
      <section ref={homeRef} className="automation-home" aria-label="What changed">
        <header className="automation-home__head">
          <span>{sinceLabel(seen.at, now).replace(/^s/, "S")}</span>
          <span className="automation-home__head-actions">
            {customised ? (
              <button
                type="button"
                onClick={() => persistLayout({ order: [], hide: [], sizes: {} })}
              >
                Reset layout
              </button>
            ) : null}
            <button type="button" onClick={markSeen}>
              {showingWasNew ? "Hide what was new" : "Mark all seen"}
            </button>
          </span>
        </header>

        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          modifiers={[stayInGrid]}
          onDragEnd={onDragEnd}
        >
          <SortableContext items={keys} strategy={rectSwappingStrategy}>
            <LayoutGroup>
              <div
                ref={gridRef}
                className="automation-home__grid"
                data-calm={calm ? "" : undefined}
                // oxlint-disable-next-line react-hooks-js/refs -- arrived marks the first render so data-arrive starts the tile stagger; state set from a mount effect would cut the stagger mid-flight
                data-arrive={!arrived.current && !reduced ? "" : undefined}
              >
                {rows.map((row, r) => (
                  <div key={r} className="automation-home__row-group" data-kind={row.kind}>
                    {row.tiles.map(({ tile, cols, rows: rowSpan }) => {
                      const key = tileKey(tile);
                      const index = visible.indexOf(tile);
                      const a = tile.automation;
                      const weight = tile.weight;
                      const tone = TILE_TONE[tile.tag];
                      return (
                        <Tile
                          key={key}
                          id={key}
                          index={index}
                          weight={weight}
                          tone={tone}
                          cols={cols}
                          rowSpan={rowSpan}
                          reduced={reduced}
                          onOpen={() => onSelect(a.task_id)}
                        >
                          <div className="automation-home__body">
                            <StatusMark kind="word" tone={TILE_STATUS_TONE[tone ?? "calm"]}>
                              {tagWord(tile)}
                            </StatusMark>
                            <span className="automation-home__mid">
                              {tile.numeral ? (
                                <span className="automation-home__numeral">
                                  {tile.tag === "next" ? <i>in</i> : null}
                                  {/* keyed on the value: a change remounts the digits and the roll plays */}
                                  <b key={tile.numeral} className="automation-home__digits">
                                    {tile.numeral}
                                  </b>
                                  <i>{tile.unit}</i>
                                </span>
                              ) : null}
                              <span className="automation-home__caption">
                                {tile.tag === "new" ? (
                                  <>
                                    {(showAllNew ? tile.members : tile.members.slice(0, 3)).map(
                                      (m) => (
                                        <span
                                          key={m.task_id}
                                          className="automation-home__line"
                                          title={
                                            m.last_result
                                              ? inlineLabel(headline(m.last_result))
                                              : undefined
                                          }
                                        >
                                          {link(m, m.name, () => onOpenLatestRun(m.task_id))}
                                        </span>
                                      )
                                    )}
                                    {!showAllNew && tile.members.length > 3 ? (
                                      <button
                                        type="button"
                                        className="automation-home__more-names"
                                        onClick={() => setShowAllNew(true)}
                                      >
                                        and {tile.members.length - 3} more
                                      </button>
                                    ) : null}
                                  </>
                                ) : (
                                  link(a)
                                )}
                              </span>
                              {tileSub(tile, { now, link, onOpenChannel, onOpenLatestRun })}
                            </span>
                            {/* a tile with room says more: the hero and a full-width strip */}
                            {tileExtra(tile, cols)}
                          </div>

                          <Button
                            iconOnly
                            size="2xs"
                            iconTone="faint"
                            className="automation-home__more"
                            data-reveal
                            aria-label="Tile options"
                            aria-haspopup="menu"
                            aria-expanded={tileMenu?.tag === tile.tag}
                            onClick={(event) => {
                              setTileMenu({ tag: tile.tag, at: menuUnder(event, "start") });
                            }}
                          >
                            <MoreHorizontal size={ICON.SM} />
                          </Button>

                          {tileActions(tile, { onRunNow, onToggle })}
                        </Tile>
                      );
                    })}
                  </div>
                ))}
              </div>
            </LayoutGroup>
          </SortableContext>
        </DndContext>
        <ContextMenu
          state={tileMenu?.at ?? null}
          onClose={() => setTileMenu(null)}
          ariaLabel="Tile options"
          entries={
            tileMenu
              ? [
                  {
                    id: "hide",
                    label: "Hide this tile",
                    run: () => persistLayout({ ...layout, hide: [...layout.hide, tileMenu.tag] })
                  }
                ]
              : []
          }
        />

        {/* the foot row: what did not change, and the way to make a new one. A
          dashed last cell rather than a tile, so it never opens a hole in the
          mosaic and never outranks what changed. */}
        <div className="automation-home__label">
          {model.unchanged.length ? "Unchanged" : "Make one"}
        </div>
        <div className="automation-home__row">
          {model.unchanged.map(({ automation: a, reason }) => (
            <span key={a.task_id} className="automation-home__cell">
              {link(a)}
              <i>{reason}</i>
            </span>
          ))}
          {layout.hide.length ? (
            <button
              type="button"
              className="automation-home__cell automation-home__cell--hidden"
              onClick={() => persistLayout({ ...layout, hide: [] })}
            >
              {layout.hide.length} hidden
            </button>
          ) : null}
          <span className="automation-home__cell automation-home__cell--create">
            <button type="button" className="automation-home__link" onClick={() => onNew(null)}>
              Create automation
            </button>
            <i>
              <button type="button" className="automation-home__link" onClick={onBrowseTemplates}>
                Browse templates
              </button>
            </i>
          </span>
        </div>
      </section>
    </>
  );
}

function Tile({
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
  weight: 1 | 2 | 3;
  tone: TileTone;
  cols: number;
  rowSpan: number;
  reduced: boolean;
  onOpen: () => void;
  children: React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging, isOver, active } =
    useSortable({ id });
  const isTarget = isOver && active != null && String(active.id) !== id;
  return (
    <motion.div
      layout={reduced ? false : "position"}
      transition={SPRING_LAYOUT}
      className="automation-home__slot"
      style={{ gridColumn: `span ${cols}`, gridRow: rowSpan > 1 ? `span ${rowSpan}` : undefined }}
    >
      <div
        ref={setNodeRef}
        data-tile={id}
        data-weight={weight}
        data-tone={tone}
        data-dragging={isDragging ? "" : undefined}
        data-target={isTarget ? "" : undefined}
        className="automation-home__tile"
        data-reveal-scope
        style={withCssVars({
          "--i": index,
          transform: CSS.Translate.toString(transform),
          transition
        })}
        onClick={(event) => {
          if ((event.target as HTMLElement).closest("a, button")) return;
          onOpen();
        }}
        {...attributes}
        {...listeners}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !isDragging && event.target === event.currentTarget) {
            event.preventDefault();
            onOpen();
            return;
          }
          listeners?.onKeyDown?.(event);
        }}
      >
        {children}
      </div>
    </motion.div>
  );
}
