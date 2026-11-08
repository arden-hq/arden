import { RailActions } from "@/components/layout/RailPlace";
import { useMemo, useState, type MouseEvent, type ReactNode } from "react";
import {
  DndContext,
  DragOverlay,
  MeasuringStrategy,
  closestCenter,
  pointerWithin,
  useDraggable,
  useDroppable,
  type CollisionDetection,
  type DragEndEvent,
  type UniqueIdentifier,
  type Modifier
} from "@dnd-kit/core";
import { getEventCoordinates } from "@dnd-kit/utilities";
import { SortableContext, arrayMove, rectSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Tooltip } from "@/components/ui/Tooltip";
import { pinSpaces } from "@/actions/spaces/records";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { showNotice } from "@/lib/toast/toast";
import { useReorderSensors } from "@/hooks/useReorderSensors";
import type { SpaceSummary } from "@/api/spaces";
import { spaceMenuEntries } from "@/actions/spaces/effects";
import { navigateToSpace } from "@/actions/navigation";
import { Plus, Search } from "@/components/icons";
import { SPACE_ROW_MARK_SIZE, SpaceMark } from "@/components/domain/space-mark/SpaceMark";
import { ContextMenu, type ContextMenuPosition } from "@/components/ui/ContextMenu";
import { Button } from "@/components/ui/Button";
import { spaceActionTarget } from "@/domain/space/spaceActions";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import { viewState } from "@/stores/view";
import { selectAtSpaceHome, selectSpaceWritable, selectOnlySpace } from "@/stores/session-space";
import { NewSpaceModal } from "@/features/sessions/components/NewSpaceModal";
import { SpaceLookPicker } from "@/features/sessions/components/SpaceLookPicker";
import { useSpaces, type SpaceItem } from "@/features/sessions/lib/useSpaces";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { railDot, type RailStatus } from "@/components/workspace/RailDot";
import { RailRow } from "@/components/workspace/RailRow";
import { RailList } from "@/components/layout/RailList";
import { ROW_REACH } from "@/components/ui/ListRow";
import { CORNER } from "@/components/layout/corners";
import { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";
import { useWorkingStripText } from "@/features/chat/lib/workingStripText";
import { BlurSwap } from "@/components/ui/BlurSwap";

export function SpacesPlace() {
  const settledSessionId = useStore((s) => s.currentSessionId);
  const pendingSessionId = useStore((s) => s.pendingSessionId);
  const sessions = useStore((s) => s.sessions);
  const spaces = useSpaces();
  const [newSpaceOpen, setNewSpaceOpen] = useState(false);
  const [spaceMenu, setSpaceMenu] = useState<
    (ContextMenuPosition & { readonly space: SpaceSummary }) | null
  >(null);
  const [lookPicker, setLookPicker] = useState<{
    readonly space: SpaceSummary;
    readonly anchor: HTMLElement;
  } | null>(null);
  const menuDetail = useStore((s) =>
    spaceMenu ? s.spaces.detailByKey[spaceMenu.space.key] : undefined
  );
  const menuWritable = useStore(
    (s) => spaceMenu === null || selectSpaceWritable(s, spaceMenu.space.key)
  );
  const onlySpace = useStore(selectOnlySpace);
  const spaceMenuList = useMemo(() => {
    if (!spaceMenu) return [];
    const space = spaceActionTarget(
      spaces.find((row) => row.space.key === spaceMenu.space.key)?.space ?? spaceMenu.space
    );
    return spaceMenuEntries(
      {
        space,
        reach: "aimed",
        mutable: menuWritable,
        onlySpace,
        panels: ["mark"],
        atSpaceHome: selectAtSpaceHome(
          { sessions, currentSessionId: settledSessionId, pendingSessionId },
          space.key,
          menuDetail?.conversation_session_id
        )
      },
      () => setLookPicker({ space: spaceMenu.space, anchor: spaceMenu.trigger })
    );
  }, [
    spaceMenu,
    spaces,
    menuDetail,
    menuWritable,
    onlySpace,
    pendingSessionId,
    sessions,
    settledSessionId
  ]);

  const sensors = useReorderSensors();
  const pinned = useMemo(() => spaces.filter((space) => space.space.pinned), [spaces]);
  const rest = useMemo(() => spaces.filter((space) => !space.space.pinned), [spaces]);
  const pinnedKeys = useMemo(() => pinned.map((space) => space.space.key), [pinned]);
  const [dragged, setDragged] = useState<SpaceItem | null>(null);
  const openMenu = (space: SpaceSummary) => (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    setSpaceMenu({
      space,
      x: event.clientX,
      y: event.clientY,
      trigger: event.currentTarget,
      source: "pointer"
    });
  };
  const titleOf = (id: UniqueIdentifier) =>
    spaces.find((space) => space.space.key === id)?.space.title ?? "Space";
  const placeOf = (id: UniqueIdentifier) => {
    if (id === PIN_ZONE) return "Pinned Spaces";
    if (id === LIST_ZONE) return "the Spaces list";
    return titleOf(id);
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setDragged(null);
    if (!over) return;
    const next = pinnedAfterDrop(pinnedKeys, String(active.id), String(over.id));
    if (next.join("\n") === pinnedKeys.join("\n")) return;
    pinSpaces(next).catch((error: unknown) =>
      showNotice(
        {
          title: "Couldn’t move the Space",
          detail: reportActionFailure("Spaces: move", error),
          status: { word: "failed", tone: "danger" }
        },
        "space-move-fail"
      )
    );
  };

  return (
    <>
      <RailActions>
        {/* Search is a rail row: its fill, magnifier and word sit on the rail's own lines. */}
        <RailRow
          kind="nav"
          data-tour="search"
          mark={<Search size={ICON.SM} />}
          label="Search"
          onClick={() => viewState().openPalette()}
        />
        <Button
          iconOnly
          size="sm"
          {...CORNER.row}
          aria-label="New Space"
          title="New Space"
          data-tour="create"
          onClick={() => setNewSpaceOpen(true)}
        >
          <Plus size={ICON.SM} />
        </Button>
      </RailActions>
      <DndContext
        sensors={sensors}
        collisionDetection={tileFirst}
        accessibility={{
          announcements: {
            onDragStart: ({ active }) => `Picked up ${titleOf(active.id)}.`,
            onDragOver: ({ active, over }) =>
              over ? `${titleOf(active.id)} is over ${placeOf(over.id)}.` : undefined,
            onDragEnd: ({ active, over }) =>
              over
                ? `${titleOf(active.id)} dropped on ${placeOf(over.id)}.`
                : `${titleOf(active.id)} put back.`,
            onDragCancel: ({ active }) => `${titleOf(active.id)} put back.`
          }
        }}
        measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
        onDragStart={({ active }) =>
          setDragged(spaces.find((space) => space.space.key === active.id) ?? null)
        }
        onDragCancel={() => setDragged(null)}
        onDragEnd={onDragEnd}
      >
        <PinnedStrip
          spaces={pinned}
          slot={dragged !== null && !dragged.space.pinned}
          openMenu={openMenu}
        />
        <EdgeScroll className={`sidebar-place__scroll workspace-rail__scroll ${ROW_REACH}`}>
          <SpaceList>
            {rest.map((space) => (
              <SpaceRow key={space.space.key} space={space} onContextMenu={openMenu(space.space)} />
            ))}
          </SpaceList>
        </EdgeScroll>
        <DragOverlay dropAnimation={null} modifiers={[onTheCursor]}>
          {dragged && (
            <span className="spaces__lifted" {...CORNER.row} aria-hidden>
              <SpaceMark
                spaceKey={dragged.space.key}
                state={dragged.state}
                size={SPACE_ROW_MARK_SIZE}
              />
            </span>
          )}
        </DragOverlay>
      </DndContext>
      <NewSpaceModal open={newSpaceOpen} onClose={() => setNewSpaceOpen(false)} />
      <ContextMenu
        state={spaceMenu}
        onClose={() => setSpaceMenu(null)}
        entries={spaceMenuList}
        className="space-row-menu"
        ariaLabel="Space actions"
      />
      {lookPicker && (
        <SpaceLookPicker
          key={lookPicker.space.key}
          space={lookPicker.space}
          anchor={lookPicker.anchor}
          onClose={() => setLookPicker(null)}
        />
      )}
    </>
  );
}

const onTheCursor: Modifier = ({
  activatorEvent,
  draggingNodeRect,
  overlayNodeRect,
  transform
}) => {
  const at = activatorEvent ? getEventCoordinates(activatorEvent) : null;
  if (!at || !draggingNodeRect) return transform;
  const width = overlayNodeRect?.width ?? draggingNodeRect.width;
  const height = overlayNodeRect?.height ?? draggingNodeRect.height;
  return {
    ...transform,
    x: transform.x + at.x - draggingNodeRect.left - width / 2,
    y: transform.y + at.y - draggingNodeRect.top - height / 2
  };
};

const PIN_ZONE = "pinned";
const LIST_ZONE = "spaces";

const tileFirst: CollisionDetection = (args) => {
  const hits = args.pointerCoordinates ? pointerWithin(args) : closestCenter(args);
  const tile = hits.find((hit) => hit.id !== PIN_ZONE && hit.id !== LIST_ZONE);
  return tile ? [tile] : hits;
};

function pinnedAfterDrop(pinned: readonly string[], moved: string, over: string): string[] {
  const from = pinned.indexOf(moved);
  if (over === LIST_ZONE) return pinned.filter((key) => key !== moved);
  if (over === PIN_ZONE) return [...pinned.filter((key) => key !== moved), moved];
  const to = pinned.indexOf(over);
  if (to < 0 || moved === over) return [...pinned];
  if (from >= 0) return arrayMove([...pinned], from, to);
  return [...pinned.slice(0, to), moved, ...pinned.slice(to)];
}

function PinnedStrip({
  spaces,
  slot,
  openMenu
}: {
  spaces: readonly SpaceItem[];
  slot: boolean;
  openMenu: (space: SpaceSummary) => (event: MouseEvent<HTMLElement>) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: PIN_ZONE });
  if (spaces.length === 0 && !slot) return null;
  return (
    <SortableContext items={spaces.map((space) => space.space.key)} strategy={rectSortingStrategy}>
      <div
        ref={setNodeRef}
        className="spaces-pinned"
        role="group"
        aria-label="Pinned Spaces"
        data-over={isOver || undefined}
      >
        {spaces.map((space) => (
          <PinnedTile key={space.space.key} space={space} onContextMenu={openMenu(space.space)} />
        ))}
        {slot && <span className="spaces-pinned__slot" {...CORNER.row} aria-hidden />}
      </div>
    </SortableContext>
  );
}

function PinnedTile({
  space: { space, ask, state, active },
  onContextMenu
}: {
  space: SpaceItem;
  onContextMenu: (event: MouseEvent<HTMLElement>) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: space.key
  });
  return (
    <Tooltip label={ask ? `${space.title}: ${ask}` : space.title}>
      <Button
        iconOnly
        ref={setNodeRef}
        size="lg"
        className="spaces-pinned__tile"
        {...CORNER.row}
        style={{ transform: CSS.Translate.toString(transform), transition }}
        {...attributes}
        {...listeners}
        aria-label={ask ? `${space.title}, ${ask}` : space.title}
        aria-current={active ? "page" : undefined}
        data-active={active || undefined}
        data-dragging={isDragging || undefined}
        data-space-key={space.key}
        onClick={() => void navigateToSpace(space.key)}
        onContextMenu={onContextMenu}
      >
        <SpaceMark spaceKey={space.key} state={state} size={SPACE_ROW_MARK_SIZE} />
      </Button>
    </Tooltip>
  );
}

function SpaceList({ children }: { children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: LIST_ZONE });
  return (
    <RailList
      as="nav"
      label="Spaces"
      ref={setNodeRef}
      fill
      data-tour="spaces"
      data-over={isOver || undefined}
    >
      {children}
    </RailList>
  );
}

function SpaceRow({
  space: { space, ask, state, active, unread, workingSessionId, workingRunId },
  onContextMenu
}: {
  space: SpaceItem;
  onContextMenu: (event: MouseEvent<HTMLElement>) => void;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: space.key });
  const blocked = state === "blocked";
  const working = state === "working" || blocked;
  let detailTone = ask ? "need" : undefined;
  if (working) detailTone = blocked ? "need" : "live";
  let dot: RailStatus | undefined = unread ? "unread" : undefined;
  if (blocked) dot = "blocked";
  return (
    <RailRow
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      density="space"
      className="spaces__row"
      data-dragging={isDragging || undefined}
      data-space-key={space.key}
      data-tour={`space:${space.key}`}
      data-tour-name={space.title}
      active={active}
      mark={<SpaceMark spaceKey={space.key} state={state} size={SPACE_ROW_MARK_SIZE} />}
      trailing={dot && railDot(dot).mark}
      label={
        <>
          {unread && <span className="sr-only">Unread: </span>}
          {space.title}
        </>
      }
      detail={
        <SpaceDetail
          working={working}
          sessionId={workingSessionId}
          runId={workingRunId}
          idleText={ask ?? space.last_line ?? space.unseen?.line ?? null}
        />
      }
      detailTone={detailTone}
      onClick={() => void navigateToSpace(space.key)}
      onContextMenu={onContextMenu}
    />
  );
}

function SpaceDetail({
  working,
  sessionId,
  runId,
  idleText
}: {
  working: boolean;
  sessionId: string | null;
  runId: string | null;
  idleText: string | null;
}) {
  const text = useWorkingStripText({ sessionId, runId });
  const { readout } = useSessionLiveStatus({ sessionId, runId, observeProgress: false });
  const label = working ? (text ?? readout.text) : idleText;
  if (!label) return null;
  return (
    <BlurSwap swapKey={label} className="max-w-full">
      <span className="truncate">{label}</span>
    </BlurSwap>
  );
}
