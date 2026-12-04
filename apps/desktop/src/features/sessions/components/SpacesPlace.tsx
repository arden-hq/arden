import { spaceIdOf } from "@arden-hq/protocol/sessions";
import { conversationSessionIdOf } from "@/api/spaces";
import { LiftedMark } from "@/components/layout/LiftedMark";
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
import { SpaceTile } from "@/features/sessions/components/SpaceTile";
import { SpaceDetail } from "@/features/sessions/components/SpaceTile";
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
import { isSpaceConversation } from "@/domain/chat/sessionPresentation";
import { spaceActionTarget } from "@/domain/space/spaceActions";
import { ICON } from "@/lib/theme/icons";
import {
  cancelScheduledPrefetch,
  prefetchSession,
  schedulePrefetchSession
} from "@/session-sync/prefetch";
import { getState, useStore } from "@/stores";
import { viewState } from "@/stores/view";
import { selectAtSpaceHome, selectSpaceWritable } from "@/stores/session-space";
import { NewSpaceModal } from "@/features/sessions/components/NewSpaceModal";
import { SpaceLookPicker } from "@/features/sessions/components/SpaceLookPicker";
import { useSpaceItems, type SpaceItem } from "@/features/sessions/lib/useSpaces";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { railDot, type RailStatus } from "@/components/workspace/RailDot";
import { RailRow } from "@/components/workspace/RailRow";
import { RailList } from "@/components/layout/RailList";
import { CORNER } from "@/components/layout/corners";
import { SPACE_MARK_STATE } from "@/components/domain/space-mark/causticRenderer";

export function SpacesPlace(): React.JSX.Element {
  const spaces = useSpaceItems();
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
  const menuAtSpaceHome = useStore(
    (s) =>
      spaceMenu !== null &&
      selectAtSpaceHome(s, spaceMenu.space.key, conversationSessionIdOf(menuDetail))
  );
  const spaceMenuList = useMemo(() => {
    if (!spaceMenu) return [];
    const listed =
      spaces.find((row) => row.space.key === spaceMenu.space.key)?.space ?? spaceMenu.space;
    const space = spaceActionTarget(listed, listed.kind);
    return spaceMenuEntries(
      {
        space,
        reach: "aimed",
        mutable: menuWritable,
        panels: ["mark"],
        atSpaceHome: menuAtSpaceHome
      },
      () => setLookPicker({ space: spaceMenu.space, anchor: spaceMenu.trigger })
    );
  }, [spaceMenu, spaces, menuWritable, menuAtSpaceHome]);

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
        measuring={{ droppable: { strategy: MeasuringStrategy.WhileDragging } }}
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
        <EdgeScroll look="rail">
          <SpaceList>
            {rest.map((space) =>
              space.space.kind === "main" ? (
                <SpaceRow
                  key={space.space.key}
                  space={space}
                  onContextMenu={openMenu(space.space)}
                />
              ) : (
                <DraggableSpaceRow
                  key={space.space.key}
                  space={space}
                  onContextMenu={openMenu(space.space)}
                />
              )
            )}
          </SpaceList>
        </EdgeScroll>
        <DragOverlay dropAnimation={null} modifiers={[onTheCursor]}>
          {dragged && (
            <LiftedMark>
              <SpaceMark
                spaceKey={dragged.space.key}
                state={dragged.state}
                size={SPACE_ROW_MARK_SIZE}
              />
            </LiftedMark>
          )}
        </DragOverlay>
      </DndContext>
      <NewSpaceModal open={newSpaceOpen} onClose={() => setNewSpaceOpen(false)} />
      <ContextMenu
        state={spaceMenu}
        onClose={() => setSpaceMenu(null)}
        entries={spaceMenuList}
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
        className="group/pinned flex flex-none flex-wrap gap-1 pb-2"
        role="group"
        aria-label="Pinned Spaces"
        data-over={isOver || undefined}
      >
        {spaces.map((space) => (
          <PinnedTile key={space.space.key} space={space} onContextMenu={openMenu(space.space)} />
        ))}
        {slot && (
          <span
            className="grid place-items-center size-[var(--rail-space-height)] shadow-[inset_0_0_0_1px_var(--edge-strong)] group-data-[over]/pinned:bg-[var(--state-hover-bg)]"
            {...CORNER.row}
            aria-hidden
          />
        )}
      </div>
    </SortableContext>
  );
}

function spaceConversationSessionId(spaceKey: string): string | undefined {
  const state = getState();
  const detailSessionId = conversationSessionIdOf(state.spaces.detailByKey[spaceKey]);
  if (detailSessionId !== null) return detailSessionId;
  return state.sessions.find((row) => spaceIdOf(row.space) === spaceKey && isSpaceConversation(row))
    ?.session_id;
}

function PinnedTile({
  space,
  onContextMenu
}: {
  space: SpaceItem;
  onContextMenu: (event: MouseEvent<HTMLElement>) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: space.space.key
  });
  return (
    <SpaceTile
      space={space}
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      {...attributes}
      {...listeners}
      data-dragging={isDragging || undefined}
      tooltipDisabled={isDragging}
      onContextMenu={onContextMenu}
      onPointerEnter={() => schedulePrefetchSession(spaceConversationSessionId(space.space.key))}
      onPointerLeave={() => cancelScheduledPrefetch(spaceConversationSessionId(space.space.key))}
      onPointerDown={(event) => {
        listeners?.onPointerDown?.(event);
        if (event.button === 0) prefetchSession(spaceConversationSessionId(space.space.key));
      }}
    />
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

type SpaceRowDrag = Pick<
  ReturnType<typeof useDraggable>,
  "attributes" | "listeners" | "setNodeRef" | "isDragging"
>;

function DraggableSpaceRow({
  space,
  onContextMenu
}: {
  space: SpaceItem;
  onContextMenu: (event: MouseEvent<HTMLElement>) => void;
}) {
  const drag = useDraggable({ id: space.space.key });
  return <SpaceRow space={space} onContextMenu={onContextMenu} drag={drag} />;
}

function SpaceRow({
  space: item,
  onContextMenu,
  drag
}: {
  space: SpaceItem;
  onContextMenu: (event: MouseEvent<HTMLElement>) => void;
  drag?: SpaceRowDrag;
}) {
  const { space, ask, state, active, unread } = item;
  const blocked = state === SPACE_MARK_STATE.blocked;
  const working = state === SPACE_MARK_STATE.working || blocked;
  let detailTone = ask ? "need" : undefined;
  if (working) detailTone = blocked ? "need" : "live";
  let dot: RailStatus | undefined = unread ? "unread" : undefined;
  if (blocked) dot = "blocked";
  return (
    <RailRow
      ref={drag?.setNodeRef}
      bind={{ ...drag?.attributes, ...drag?.listeners }}
      density="space"
      look="space"
      data-dragging={drag?.isDragging || undefined}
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
      detail={<SpaceDetail space={item} />}
      detailTone={detailTone}
      onPointerEnter={() => schedulePrefetchSession(spaceConversationSessionId(space.key))}
      onPointerLeave={() => cancelScheduledPrefetch(spaceConversationSessionId(space.key))}
      onPointerDown={(event) => {
        drag?.listeners?.onPointerDown?.(event);
        if (event.button === 0) prefetchSession(spaceConversationSessionId(space.key));
      }}
      onClick={() => void navigateToSpace(space.key)}
      onContextMenu={onContextMenu}
    />
  );
}
