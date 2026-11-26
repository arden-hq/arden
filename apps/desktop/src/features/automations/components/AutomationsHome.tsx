import { after } from "@/lib/dom/schedule";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import { readStored, writeStored } from "@/lib/data/storage";
import { isRecord } from "@arden-hq/std/json";
import { useCallback, useMemo, useRef, useState } from "react";
import { DndContext, closestCenter, type DragEndEvent, type Modifier } from "@dnd-kit/core";
import { SortableContext, rectSwappingStrategy } from "@dnd-kit/sortable";
import { useReorderSensors } from "@/hooks/useReorderSensors";
import { LayoutGroup } from "motion/react";
import { Stack } from "@/components/layout/Layout";
import type { Automation } from "@/api/types";
import type { AutomationPreset } from "@/features/automations/lib/templates";
import { lastResultText } from "@/domain/automation/automationFacts";
import { Button } from "@/components/ui/Button";
import { inlineLabel } from "@/lib/markdown/inlineMarkup";
import {
  deriveHome,
  packRows,
  sinceLabel,
  startOfToday,
  type HomeTag,
  type HomeTile,
  HOME_TAG
} from "@/features/automations/lib/home";
import { headline } from "@/domain/automation/automationOutcome";
import { clampToBounds } from "@/features/automations/components/homeBounds";
import { reduceMotion } from "@/lib/motion/reduceMotion";
import { StatusMark } from "@/components/ui/StatusMark";
import type { StatusTone } from "@/lib/theme/statusTone";
import { useOnMount } from "@/lib/react/useOnMount";
import { useVisibilityPoll } from "@/lib/react/useVisibilityPoll";
import {
  TileActions,
  TileExtra,
  TileSub
} from "@/features/automations/components/AutomationTileParts";
import { isBlocked } from "@/features/automations/lib/home";
import { fadeOutGlanceTile } from "@/components/layout/glanceTile";
import {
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
  GlanceHiddenCell,
  GlanceLine,
  GlanceLink,
  GlanceMid,
  GlanceMore,
  GlanceNamesToggle,
  GlanceNumeral,
  GlancePage,
  GlanceRow,
  GlanceTile,
  type GlanceTone
} from "@/components/layout/GlanceBoard";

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

const TAGS: ReadonlyArray<HomeTag> = Object.values(HOME_TAG);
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

function tagWord(tile: HomeTile): string {
  return tile.tag === HOME_TAG.failing && isBlocked(tile.automation)
    ? "Blocked"
    : TAG_WORD[tile.tag];
}

type TileTone = GlanceTone;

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
  onNew: (preset: AutomationPreset | null) => void;
  onBrowseTemplates: () => void;
}): React.JSX.Element {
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
  const calm = !model.tiles.some((t) => t.tag === HOME_TAG.failing);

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

  useVisibilityPoll(
    () => {
      const m = Math.floor(Date.now() / 60_000);
      setMinute((current) => (current === m ? current : m));
    },
    5_000,
    { runNow: false }
  );

  const gridRef = useRef<HTMLDivElement>(null);
  const reduced = reduceMotion();
  const arrived = useRef(false);
  useOnMount(() => {
    arrived.current = true;
  });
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
    const next = { at: stamp, before: seen.at };
    if (fresh && !reduced) {
      fadeOutGlanceTile(fresh);
      after(170, () => persistSeen(next));
    } else persistSeen(next);
  };
  const showingWasNew = seen.before != null && seen.at > seen.before;
  const customised =
    layout.order.length > 0 || layout.hide.length > 0 || Object.keys(layout.sizes).length > 0;

  const link = (a: Automation, label?: string, open?: () => void) => (
    <GlanceLink
      href={`arden:automation/${encodeURIComponent(a.automation_ref ?? a.task_id)}`}
      onPress={() => {
        if (open) open();
        else onSelect(a.task_id);
      }}
    >
      {label ?? a.name}
    </GlanceLink>
  );

  return (
    <>
      <GlancePage label="What changed">
        <GlanceBar>
          <Stack row nowrap spread baseline>
            <span>{sinceLabel(seen.at, now).replace(/^s/, "S")}</span>
            <Stack row nowrap gap="lg">
              {customised ? (
                <Button
                  variant="bare"
                  onClick={() => persistLayout({ order: [], hide: [], sizes: {} })}
                >
                  Reset layout
                </Button>
              ) : null}
              <Button variant="bare" onClick={markSeen}>
                {showingWasNew ? "Hide what was new" : "Mark all seen"}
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
                      const index = visible.indexOf(tile);
                      const a = tile.automation;
                      const weight = tile.weight;
                      const tone = TILE_TONE[tile.tag];
                      return (
                        <GlanceTile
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
                          <GlanceBody>
                            <StatusMark kind="word" tone={TILE_STATUS_TONE[tone ?? "calm"]}>
                              {tagWord(tile)}
                            </StatusMark>
                            <GlanceMid>
                              {tile.numeral ? (
                                <GlanceNumeral>
                                  {tile.tag === HOME_TAG.next ? <i>in</i> : null}
                                  <GlanceDigits value={tile.numeral} />
                                  <i>{tile.unit}</i>
                                </GlanceNumeral>
                              ) : null}
                              <GlanceCaption>
                                {tile.tag === HOME_TAG.new ? (
                                  <>
                                    {(showAllNew ? tile.members : tile.members.slice(0, 3)).map(
                                      (m) => {
                                        const result = lastResultText(m);
                                        return (
                                          <GlanceLine
                                            key={m.task_id}
                                            title={
                                              result === null
                                                ? undefined
                                                : inlineLabel(headline(result))
                                            }
                                          >
                                            {link(m, m.name, () => onOpenLatestRun(m.task_id))}
                                          </GlanceLine>
                                        );
                                      }
                                    )}
                                    {!showAllNew && tile.members.length > 3 ? (
                                      <GlanceNamesToggle onPress={() => setShowAllNew(true)}>
                                        and {tile.members.length - 3} more
                                      </GlanceNamesToggle>
                                    ) : null}
                                  </>
                                ) : (
                                  link(a)
                                )}
                              </GlanceCaption>
                              <TileSub
                                tile={tile}
                                now={now}
                                link={link}
                                onOpenChannel={onOpenChannel}
                                onOpenLatestRun={onOpenLatestRun}
                              />
                            </GlanceMid>
                            <TileExtra tile={tile} cols={cols} />
                          </GlanceBody>

                          <GlanceMore
                            expanded={tileMenu?.tag === tile.tag}
                            onOpen={(event) => {
                              setTileMenu({ tag: tile.tag, at: menuUnder(event, "start") });
                            }}
                          />

                          <TileActions tile={tile} onRunNow={onRunNow} onToggle={onToggle} />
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
          {layout.hide.length ? (
            <GlanceHiddenCell onPress={() => persistLayout({ ...layout, hide: [] })}>
              {layout.hide.length} hidden
            </GlanceHiddenCell>
          ) : null}
          <GlanceCreateCell>
            <GlanceButtonLink onPress={() => onNew(null)}>Create automation</GlanceButtonLink>
            <i>
              <GlanceButtonLink onPress={onBrowseTemplates}>Browse templates</GlanceButtonLink>
            </i>
          </GlanceCreateCell>
        </GlanceCells>
      </GlancePage>
    </>
  );
}
