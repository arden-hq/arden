import { isRecord } from "@arden-hq/std/json";
import { upperFirst } from "@arden-hq/std/text";
import { closestCenter, DndContext, type DragEndEvent, type Modifier } from "@dnd-kit/core";
import { rectSwappingStrategy, SortableContext } from "@dnd-kit/sortable";
import { LayoutGroup } from "motion/react";
import { useMemo, useRef, useState, type ReactNode } from "react";
import type { Automation } from "@/api/types";
import {
  GlanceActions,
  GlanceBar,
  GlanceBody,
  GlanceBoard,
  GlanceButtonLink,
  GlanceCaption,
  GlanceCell,
  GlanceCells,
  GlanceCellsLabel,
  GlanceCreateCell,
  GlanceDigits,
  GlanceExtra,
  GlanceHiddenCell,
  GlanceLine,
  GlanceLink,
  GlanceMid,
  GlanceMore,
  GlanceNamesToggle,
  GlanceNumeral,
  GlancePage,
  GlanceRow,
  GlanceSub,
  GlanceTile,
  type GlanceTone
} from "@/components/layout/GlanceBoard";
import { Stack } from "@/components/layout/Layout";
import { fadeOutGlanceTile } from "@/components/layout/glanceTile";
import { Button } from "@/components/ui/Button";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import { StatusMark } from "@/components/ui/StatusMark";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import { lastCompletedLine } from "@/domain/automation/agentRun";
import {
  lastResultText,
  lastRunAt,
  manualRunAllowed,
  nextRunAt,
  waitingOn
} from "@/domain/automation/automationFacts";
import { automationChatId } from "@/domain/automation/automationFilters";
import { headline } from "@/domain/automation/automationOutcome";
import {
  deriveHome,
  dueLine,
  failingWords,
  HEADLINE_WIDTH,
  HOME_TAG,
  isBlocked,
  latestFailed,
  packRows,
  runningFor,
  runsLine,
  sinceLabel,
  startOfToday,
  triggerLine,
  type HomeTag,
  type HomeTile
} from "@/features/automations/lib/home";
import type { AutomationPreset } from "@/features/automations/lib/templates";
import { useReorderSensors } from "@/hooks/useReorderSensors";
import { useTimeTicker } from "@/hooks/useTimeTicker";
import { readStored, writeStored } from "@/lib/data/storage";
import { after } from "@/lib/dom/schedule";
import { formatRelativeFromNow } from "@/lib/format/format";
import { inlineLabel } from "@/lib/markdown/inlineMarkup";
import { reduceMotion } from "@/lib/motion/reduceMotion";
import { useOnMount } from "@/lib/react/useOnMount";
import type { StatusTone } from "@/lib/theme/statusTone";

const LAYOUT_KEY = "arden.desktop.automations.home.layout";
const SEEN_KEY = "arden.desktop.automations.home.seen";
const TAGS: ReadonlyArray<HomeTag> = Object.values(HOME_TAG);
const isTag = (x: unknown): x is HomeTag =>
  typeof x === "string" && (TAGS as ReadonlyArray<string>).includes(x);

interface Layout {
  readonly order: ReadonlyArray<HomeTag>;
  readonly hide: ReadonlyArray<HomeTag>;
  readonly sizes: Partial<Record<HomeTag, 1 | 2 | 3>>;
}
interface Seen {
  readonly at: number;
  readonly before: number | null;
}

const readJson = <T,>(key: string): Partial<T> =>
  readStored(key, (v) => (isRecord(v) ? (v as Partial<T>) : undefined)) ?? {};

function readLayout(): Layout {
  const s = readJson<Layout>(LAYOUT_KEY);
  const sizes: Partial<Record<HomeTag, 1 | 2 | 3>> = {};
  if (s.sizes && typeof s.sizes === "object")
    for (const [k, v] of Object.entries(s.sizes))
      if (isTag(k) && (v === 1 || v === 2 || v === 3)) sizes[k] = v;
  return {
    order: Array.isArray(s.order) ? s.order.filter(isTag) : [],
    hide: Array.isArray(s.hide) ? s.hide.filter(isTag) : [],
    sizes
  };
}

function readSeen(now: number): Seen {
  const s = readJson<Seen>(SEEN_KEY);
  return {
    at: typeof s.at === "number" && Number.isFinite(s.at) ? s.at : startOfToday(now),
    before: typeof s.before === "number" && Number.isFinite(s.before) ? s.before : null
  };
}

const TAG_WORD: Record<HomeTag, string> = {
  failing: "Still failing",
  needs: "Asking",
  next: "Next",
  new: "New",
  now: "Now",
  still: "Still"
};
const TILE_TONE: Record<HomeTag, GlanceTone> = {
  failing: "failing",
  needs: "failing",
  next: undefined,
  new: undefined,
  now: "running",
  still: undefined
};
const TILE_STATUS_TONE: Record<NonNullable<GlanceTone> | "calm", StatusTone> = {
  failing: "bad",
  running: "accent",
  calm: "quiet"
};
const tileKey = (t: HomeTile) =>
  t.tag === "needs" || t.tag === "now" || t.tag === "still"
    ? `${t.tag}:${t.automation.task_id}`
    : t.tag;

const Headline = ({ markdown }: { markdown: string }) => (
  <InlineMarkup text={headline(markdown)} max={HEADLINE_WIDTH} />
);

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
  onNew: (preset: AutomationPreset | null) => void;
  onBrowseTemplates: () => void;
}): React.JSX.Element {
  const [showAllNew, setShowAllNew] = useState(false);
  const [layout, setLayout] = useState<Layout>(readLayout);
  const [seen, setSeen] = useState<Seen>(() => readSeen(Date.now()));
  const [tileMenu, setTileMenu] = useState<{ tag: HomeTag; at: MenuAt } | null>(null);
  const now = Math.floor(useTimeTicker(60_000) / 60_000) * 60_000;
  const gridRef = useRef<HTMLDivElement>(null);
  const reduced = reduceMotion();
  const arrived = useRef(false);
  useOnMount(() => {
    arrived.current = true;
  });
  const sensors = useReorderSensors();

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
    return tiles.map((t) => ({
      ...t,
      weight: layout.sizes[t.tag] ?? (calm && t.weight === 3 ? (2 as const) : t.weight)
    }));
  }, [calm, layout, model.tiles]);
  const rows = useMemo(() => packRows(visible), [visible]);
  const keys = useMemo(() => visible.map(tileKey), [visible]);

  const persistLayout = (next: Layout) => {
    setLayout(next);
    writeStored(LAYOUT_KEY, next);
  };
  const persistSeen = (next: Seen) => {
    setSeen(next);
    writeStored(SEEN_KEY, next);
  };

  const stayInGrid: Modifier = ({ transform, draggingNodeRect: node }) => {
    const b = gridRef.current?.getBoundingClientRect();
    if (!b || !node) return transform;
    const clamp = (d: number, lo: number, hi: number) => Math.min(Math.max(d, lo), hi);
    return {
      ...transform,
      x: clamp(transform.x, b.left - node.left, b.right - node.right),
      y: clamp(transform.y, b.top - node.top, b.bottom - node.bottom)
    };
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = keys.indexOf(String(active.id));
    const to = keys.indexOf(String(over.id));
    const a = visible[from];
    const b = visible[to];
    if (!a || !b) return;
    const next = [...keys];
    next[from] = tileKey(b);
    next[to] = tileKey(a);
    persistLayout({
      ...layout,
      order: [...new Set(next.map((k) => k.split(":")[0] as HomeTag))],
      sizes:
        a.weight === b.weight
          ? layout.sizes
          : { ...layout.sizes, [a.tag]: b.weight, [b.tag]: a.weight }
    });
  };

  const markSeen = () => {
    if (seen.before != null && seen.at > seen.before)
      return persistSeen({ at: seen.before, before: null });
    const next = { at: Date.now(), before: seen.at };
    const fresh = gridRef.current?.querySelector<HTMLElement>('[data-tile="new"]');
    if (fresh && !reduced) {
      fadeOutGlanceTile(fresh);
      after(170, () => persistSeen(next));
    } else persistSeen(next);
  };

  const link = (a: Automation, label?: string, open?: () => void) => (
    <GlanceLink
      href={`arden:automation/${encodeURIComponent(a.automation_ref ?? a.task_id)}`}
      onPress={() => (open ? open() : onSelect(a.task_id))}
    >
      {label ?? a.name}
    </GlanceLink>
  );

  const renderSub = (tile: HomeTile): ReactNode => {
    const a = tile.automation;
    const chatId = automationChatId(a);
    if (tile.tag === "needs") {
      const req = waitingOn(a) === "connection" ? "connection required" : "approval required";
      return (
        <GlanceSub>
          {chatId === null ? "open to continue" : link(a, req, () => onOpenChannel(chatId))}
        </GlanceSub>
      );
    }
    if (tile.tag === "failing") {
      const failing = failingWords(a);
      return (
        <GlanceSub>
          {link(a, failing.status, () => onOpenLatestRun(a.task_id))}
          {failing.when === null ? null : ` ${failing.when}`}
        </GlanceSub>
      );
    }
    if (tile.tag === "next") {
      const due = nextRunAt(a);
      return <GlanceSub title={triggerLine(a)}>{due ? dueLine(due, now) : null}</GlanceSub>;
    }
    if (tile.tag === "now")
      return (
        <GlanceSub>
          {chatId && a.kind === "user"
            ? link(a, runningFor(a, now), () => onOpenChannel(chatId))
            : runningFor(a, now)}
        </GlanceSub>
      );
    return tile.tag === "still" ? <GlanceSub>never run</GlanceSub> : null;
  };

  const renderExtra = (tile: HomeTile, cols: number): ReactNode => {
    const a = tile.automation;
    const res = lastResultText(a);
    if (tile.tag === "failing" && cols >= 8)
      return (
        <GlanceExtra>
          {a.recent_statuses.length > 0 && <span>Last runs: {runsLine(a.recent_statuses)}</span>}
          {res !== null && (
            <span>
              {!isBlocked(a) && "failed, "}
              <Headline markdown={res} />
            </span>
          )}
          <span>{triggerLine(a)}</span>
        </GlanceExtra>
      );
    if (cols < 6) return null;
    if (tile.tag === "next")
      return (
        <GlanceExtra>
          {lastRunAt(a) !== null && (
            <span>
              {upperFirst(lastCompletedLine(a) ?? "")}
              {res !== null && !latestFailed(a) && (
                <>
                  {", "}
                  <Headline markdown={res} />
                </>
              )}
            </span>
          )}
          {latestFailed(a) && (
            <span>
              Latest attempt failed
              {res !== null && (
                <>
                  {", "}
                  <Headline markdown={res} />
                </>
              )}
            </span>
          )}
        </GlanceExtra>
      );
    if (tile.tag === "still") {
      const due = nextRunAt(a);
      return (
        <GlanceExtra>
          <span>
            made {formatRelativeFromNow(a.created_at)}, {triggerLine(a)}
            {due ? `, due ${formatRelativeFromNow(due)}` : ""}
          </span>
        </GlanceExtra>
      );
    }
    if (tile.tag === "now")
      return (
        <GlanceExtra>
          <span>
            {triggerLine(a)}
            {lastRunAt(a) ? `, ${lastCompletedLine(a)}` : ""}
          </span>
        </GlanceExtra>
      );
    return null;
  };

  const customised =
    layout.order.length > 0 || layout.hide.length > 0 || Object.keys(layout.sizes).length > 0;

  return (
    <GlancePage label="What changed">
      <GlanceBar>
        <Stack row nowrap spread baseline>
          <span>{sinceLabel(seen.at, now).replace(/^s/, "S")}</span>
          <Stack row nowrap gap="lg">
            {customised && (
              <Button
                variant="bare"
                onClick={() => persistLayout({ order: [], hide: [], sizes: {} })}
              >
                Reset layout
              </Button>
            )}
            <Button variant="bare" onClick={markSeen}>
              {seen.before != null && seen.at > seen.before ? "Hide what was new" : "Mark all seen"}
            </Button>
          </Stack>
        </Stack>
      </GlanceBar>

      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[stayInGrid]}
        onDragEnd={onDragEnd}
      >
        <SortableContext items={keys} strategy={rectSwappingStrategy}>
          <LayoutGroup>
            <GlanceBoard
              ref={gridRef}
              calm={calm}
              // oxlint-disable-next-line react-hooks-js/refs -- arrived marks the first render so data-arrive starts the tile stagger; state set from a mount effect would cut the stagger mid-flight
              arrive={!arrived.current && !reduced}
            >
              {rows.map((row, r) => (
                <GlanceRow key={r} kind={row.kind}>
                  {row.tiles.map(({ tile, cols, rows: rowSpan }) => {
                    const key = tileKey(tile);
                    const a = tile.automation;
                    const tone = TILE_TONE[tile.tag];
                    return (
                      <GlanceTile
                        key={key}
                        id={key}
                        index={visible.indexOf(tile)}
                        weight={tile.weight}
                        tone={tone}
                        cols={cols}
                        rowSpan={rowSpan}
                        reduced={reduced}
                        onOpen={() => onSelect(a.task_id)}
                      >
                        <GlanceBody>
                          <StatusMark kind="word" tone={TILE_STATUS_TONE[tone ?? "calm"]}>
                            {tile.tag === "failing" && isBlocked(a)
                              ? "Blocked"
                              : TAG_WORD[tile.tag]}
                          </StatusMark>
                          <GlanceMid>
                            {tile.numeral && (
                              <GlanceNumeral>
                                {tile.tag === "next" && <i>in</i>}
                                <GlanceDigits value={tile.numeral} />
                                <i>{tile.unit}</i>
                              </GlanceNumeral>
                            )}
                            <GlanceCaption>
                              {tile.tag === "new" ? (
                                <>
                                  {(showAllNew ? tile.members : tile.members.slice(0, 3)).map(
                                    (m) => {
                                      const res = lastResultText(m);
                                      return (
                                        <GlanceLine
                                          key={m.task_id}
                                          title={res ? inlineLabel(headline(res)) : undefined}
                                        >
                                          {link(m, m.name, () => onOpenLatestRun(m.task_id))}
                                        </GlanceLine>
                                      );
                                    }
                                  )}
                                  {!showAllNew && tile.members.length > 3 && (
                                    <GlanceNamesToggle onPress={() => setShowAllNew(true)}>
                                      and {tile.members.length - 3} more
                                    </GlanceNamesToggle>
                                  )}
                                </>
                              ) : (
                                link(a)
                              )}
                            </GlanceCaption>
                            {renderSub(tile)}
                          </GlanceMid>
                          {renderExtra(tile, cols)}
                        </GlanceBody>
                        <GlanceMore
                          expanded={tileMenu?.tag === tile.tag}
                          onOpen={(e) => setTileMenu({ tag: tile.tag, at: menuUnder(e, "start") })}
                        />
                        {(() => {
                          if (tile.tag === "failing") {
                            return (
                              <GlanceActions>
                                {manualRunAllowed(a) && (
                                  <Button variant="primary" size="sm" onClick={() => onRunNow(a)}>
                                    Run now
                                  </Button>
                                )}
                                <Button size="sm" onClick={() => onToggle(a)}>
                                  {a.enabled ? "Pause automation" : "Resume automation"}
                                </Button>
                              </GlanceActions>
                            );
                          }
                          if (
                            (tile.tag === "next" || tile.tag === "still") &&
                            manualRunAllowed(a)
                          ) {
                            return (
                              <GlanceActions>
                                <Button size="sm" onClick={() => onRunNow(a)}>
                                  Run now
                                </Button>
                              </GlanceActions>
                            );
                          }
                          return null;
                        })()}
                      </GlanceTile>
                    );
                  })}
                </GlanceRow>
              ))}
            </GlanceBoard>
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

      <GlanceCellsLabel>{model.unchanged.length ? "Unchanged" : "Make one"}</GlanceCellsLabel>
      <GlanceCells>
        {model.unchanged.map(({ automation: a, reason }) => (
          <GlanceCell key={a.task_id}>
            {link(a)}
            <i>{reason}</i>
          </GlanceCell>
        ))}
        {layout.hide.length > 0 && (
          <GlanceHiddenCell onPress={() => persistLayout({ ...layout, hide: [] })}>
            {layout.hide.length} hidden
          </GlanceHiddenCell>
        )}
        <GlanceCreateCell>
          <GlanceButtonLink onPress={() => onNew(null)}>Create automation</GlanceButtonLink>
          <i>
            <GlanceButtonLink onPress={onBrowseTemplates}>Browse templates</GlanceButtonLink>
          </i>
        </GlanceCreateCell>
      </GlanceCells>
    </GlancePage>
  );
}
