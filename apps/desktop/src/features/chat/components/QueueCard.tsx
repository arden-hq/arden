import { withFileNames } from "@arden-hq/protocol/chat";
import { isImeKey } from "@/lib/dom/keyboard";
import { shortcutCaps } from "@/lib/shell/shortcuts";
import { Tooltip } from "@/components/ui/Tooltip";
import { memo, useEffect, useRef, useState, type ComponentProps } from "react";
import { AnimatePresence, motion, useAnimationControls, useIsPresent } from "motion/react";
import { usePresenceInert } from "@/lib/motion/presence";
import { useShallow } from "zustand/react/shallow";
import { ArrowTurnForward, ChevronDown, PencilEdit02, X } from "@/components/icons";
import {
  cancelQueuedMessageUndoable,
  moveQueuedMessage,
  sendQueuedMessageNow
} from "@/actions/messages";
import { fetchQueuedMessages } from "@/actions/queue";
import { startVisiblePoll } from "@/lib/dom/visiblePoll";
import { useStore, type QueuedMessage } from "@/stores";
import { selectDraft, selectPendingFiles, selectPendingImages } from "@/stores/composer-draft";
import { ICON } from "@/lib/theme/icons";
import { MotionMark } from "@/components/ui/MotionMark";
import { EXIT_FAST, SPRING_BUMP } from "@/lib/motion/tokens";
import {
  QUEUE_ITEM_HEIGHT_PX,
  QUEUE_MIRROR_MS,
  QUEUE_SPRING,
  QUEUE_STACK_GAP_PX,
  QUEUE_STACK_MAX_PEEKS,
  QUEUE_STACK_PEEK_PX,
  QUEUE_STACK_SCALE_STEP,
  isWaitingQueuedMessage,
  queueStackExtentPx
} from "@/features/chat/lib/queue";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { useLatest } from "@/lib/react/useLatest";
import { useCardChord } from "@/features/chat/hooks/useCardChord";
import { countOf } from "@arden-hq/std/count";

interface QueueCardProps {
  onEdit: (message: QueuedMessage) => void;
}

export const QueueCard = memo(function QueueCard({ onEdit }: QueueCardProps) {
  const queued = useStore(
    useShallow((state) => state.queuedMessages.filter(isWaitingQueuedMessage))
  );
  const [next] = queued;
  const sessionId = useStore((state) => state.currentSessionId);
  const waiting = queued.length > 0;
  useEffect(() => {
    if (sessionId === null || !waiting) return;
    return startVisiblePoll({
      run: () => void fetchQueuedMessages(sessionId),
      everyMs: QUEUE_MIRROR_MS,
      runNow: false
    });
  }, [sessionId, waiting]);
  useCardChord(
    "queued",
    next?.clientId,
    (event) => {
      if (event.target instanceof Element && event.target.closest(".board-queue-stack__item"))
        return "absent";
      const state = useStore.getState();
      if (
        selectDraft(state).trim() ||
        selectPendingFiles(state).length > 0 ||
        selectPendingImages(state).length > 0 ||
        state.editingId
      )
        return "absent";
      return state.queuedMessages.some(isWaitingQueuedMessage) ? "ready" : "absent";
    },
    () => {
      const message = useStore.getState().queuedMessages.find(isWaitingQueuedMessage);
      if (message) void sendQueuedMessageNow(message.clientId);
    }
  );
  return (
    <AnimatePresence>
      {queued.length > 0 && <QueueStack queued={queued} onEdit={onEdit} />}
    </AnimatePresence>
  );
});

function QueueStack({ queued, onEdit }: QueueCardProps & { queued: QueuedMessage[] }) {
  const isPresent = useIsPresent();
  const presence = usePresenceInert();
  const stackCount = queued.length;
  const collapsedStackHeight =
    QUEUE_ITEM_HEIGHT_PX +
    Math.min(Math.max(stackCount - 1, 0), QUEUE_STACK_MAX_PEEKS) * QUEUE_STACK_PEEK_PX;
  const expandedStackHeight =
    stackCount * QUEUE_ITEM_HEIGHT_PX + Math.max(stackCount - 1, 0) * QUEUE_STACK_GAP_PX;
  const stackRef = useRef<HTMLDivElement>(null);
  const [stackHovered, setStackHovered] = useState(false);
  const [stackFocused, setStackFocused] = useState(false);
  const [pointerDownId, setPointerDownId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragY, setDragY] = useState(0);
  const dragStartYRef = useRef(0);
  const queueLengthRef = useLatest(stackCount);

  const [isTouch, setIsTouch] = useState(false);
  const [tapExpanded, setTapExpanded] = useState(false);
  useEffect(() => {
    const media = window.matchMedia?.("(hover: none)");
    if (!media) return;
    const update = () => setIsTouch(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const stackChanged = useDepsChanged([stackCount]);
  if (stackChanged && stackCount === 0) setTapExpanded(false);

  const stackExpanded =
    stackHovered || stackFocused || pointerDownId !== null || draggingId !== null || tapExpanded;
  const slotY = (index: number) => -index * (QUEUE_ITEM_HEIGHT_PX + QUEUE_STACK_GAP_PX);

  const stackBump = useAnimationControls();
  const previousCountRef = useRef(stackCount);
  useEffect(() => {
    const previous = previousCountRef.current;
    previousCountRef.current = stackCount;
    if (stackCount > previous && previous > 0 && !stackExpanded) {
      stackBump.set({ y: -7 });
      void stackBump.start({
        y: 0,
        transition: SPRING_BUMP
      });
    }
  }, [stackBump, stackCount, stackExpanded]);

  useEffect(() => {
    if (!pointerDownId || !isPresent) return;
    let started = false;
    const onMove = (event: PointerEvent) => {
      const element = stackRef.current;
      if (!element) return;
      if (!started) {
        if (Math.abs(event.clientY - dragStartYRef.current) < 4) return;
        started = true;
        setDraggingId(pointerDownId);
      }
      const rect = element.getBoundingClientRect();
      const fromBottom = rect.bottom - event.clientY;
      const slot = Math.max(
        0,
        Math.min(
          queueLengthRef.current - 1,
          Math.floor(fromBottom / (QUEUE_ITEM_HEIGHT_PX + QUEUE_STACK_GAP_PX))
        )
      );
      moveQueuedMessage(pointerDownId, slot);
      const minY = -(queueLengthRef.current - 1) * (QUEUE_ITEM_HEIGHT_PX + QUEUE_STACK_GAP_PX);
      setDragY(Math.max(minY, Math.min(0, event.clientY - rect.bottom + QUEUE_ITEM_HEIGHT_PX / 2)));
    };
    const onUp = () => {
      setPointerDownId(null);
      setDraggingId(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [isPresent, pointerDownId, queueLengthRef]);

  return (
    <motion.div
      className="board-queue-room reading-column"
      {...presence}
      initial={{ height: 0 }}
      animate={{ height: queueStackExtentPx(stackCount) }}
      exit={{ height: 0, transition: EXIT_FAST }}
      transition={QUEUE_SPRING}
    >
      <motion.div
        ref={stackRef}
        className="board-queue-stack"
        role="list"
        aria-label="Queued messages"
        initial={{ opacity: 0 }}
        animate={{
          opacity: 1,
          height: stackExpanded ? expandedStackHeight : collapsedStackHeight
        }}
        exit={{ opacity: 0, transition: EXIT_FAST }}
        transition={QUEUE_SPRING}
        onMouseEnter={() => setStackHovered(true)}
        onMouseLeave={() => setStackHovered(false)}
        onFocus={() => setStackFocused(true)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setStackFocused(false);
        }}
      >
        <motion.div animate={stackBump} className="board-queue-stack__deck">
          {isTouch && stackExpanded && (
            <button
              type="button"
              className="board-queue-stack__gutter board-queue-stack__collapse"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                setTapExpanded(false);
              }}
              aria-label="Collapse queued messages"
              title="Collapse queued messages"
            >
              <ChevronDown size={ICON.MD} />
            </button>
          )}

          <AnimatePresence initial={false}>
            {queued.map((message, index) => {
              const peek = Math.min(index, QUEUE_STACK_MAX_PEEKS);
              const isDragging = draggingId === message.clientId;
              const target = stackExpanded
                ? {
                    y: isDragging ? dragY : slotY(index),
                    scale: isDragging ? 1.03 : 1,
                    opacity: 1
                  }
                : {
                    y: -peek * QUEUE_STACK_PEEK_PX,
                    scale: 1 - peek * QUEUE_STACK_SCALE_STEP,
                    opacity: index <= QUEUE_STACK_MAX_PEEKS ? 1 : 0
                  };
              const content =
                withFileNames(message.text) ||
                (message.images?.length ? countOf(message.images.length, "attachment") : "");

              return (
                <QueuePresenceArticle
                  key={message.clientId}
                  role="listitem"
                  className="board-queue-stack__item"
                  data-status={message.status}
                  tabIndex={0}
                  onKeyDown={(event) => {
                    if (
                      event.key !== "Enter" ||
                      !(event.metaKey || event.ctrlKey) ||
                      event.shiftKey ||
                      event.altKey ||
                      isImeKey(event)
                    )
                      return;
                    event.preventDefault();
                    event.stopPropagation();
                    if (!event.repeat) void sendQueuedMessageNow(message.clientId);
                  }}
                  onDoubleClick={() => onEdit(message)}
                  onClick={() => {
                    if (isTouch && !stackExpanded) setTapExpanded(true);
                  }}
                  onPointerDown={(event) => {
                    if (!stackExpanded || event.button !== 0) return;
                    dragStartYRef.current = event.clientY;
                    setDragY(slotY(index));
                    setPointerDownId(message.clientId);
                  }}
                  initial={{ opacity: 0, y: 14, scale: 0.96 }}
                  animate={target}
                  exit={{
                    opacity: 0,
                    scale: 0.9,
                    transition: EXIT_FAST
                  }}
                  transition={isDragging ? { duration: 0 } : QUEUE_SPRING}
                  style={{
                    zIndex: isDragging ? 200 : 100 - index,
                    cursor: stackExpanded ? "grab" : "default",
                    touchAction: stackExpanded ? "none" : undefined,
                    pointerEvents: stackExpanded || index <= QUEUE_STACK_MAX_PEEKS ? "auto" : "none"
                  }}
                  aria-label={`Queued message: ${content}`}
                >
                  {message.images && message.images.length > 0 && (
                    <span className="board-queue-stack__thumbnails" aria-hidden>
                      {message.images.slice(0, 3).map((image, imageIndex) => (
                        <img
                          key={`${image.mediaType}-${imageIndex}`}
                          src={`data:${image.mediaType};base64,${image.data}`}
                          alt=""
                          className="image-edge"
                        />
                      ))}
                      {message.images.length > 3 && <span>+{message.images.length - 3}</span>}
                    </span>
                  )}
                  {index === 0 && message.status !== "failed" && (
                    <MotionMark motion="queue" size={ICON.SM} className="text-muted" />
                  )}
                  <Tooltip label={message.failedReason ?? ""} disabled={!message.failedReason}>
                    <strong className={message.status === "failed" ? "is-failed" : undefined}>
                      {content}
                    </strong>
                  </Tooltip>
                  <span className="board-queue-stack__actions">
                    <Tooltip label="Send now" shortcut={shortcutCaps("steerRun")}>
                      <button
                        type="button"
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                          event.stopPropagation();
                          void sendQueuedMessageNow(message.clientId);
                        }}
                        aria-label="Send queued message now"
                        aria-keyshortcuts="Meta+Enter Control+Enter"
                      >
                        <ArrowTurnForward size={ICON.SM} />
                      </button>
                    </Tooltip>
                    <button
                      type="button"
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation();
                        onEdit(message);
                      }}
                      aria-label="Edit queued message"
                      title="Edit queued message"
                    >
                      <PencilEdit02 size={ICON.SM} />
                    </button>
                    <button
                      type="button"
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation();
                        cancelQueuedMessageUndoable(message.clientId, {
                          title: "Removed from the queue"
                        });
                      }}
                      aria-label="Remove queued message"
                      title="Remove from queue"
                    >
                      <X size={ICON.SM} />
                    </button>
                  </span>
                </QueuePresenceArticle>
              );
            })}
          </AnimatePresence>
        </motion.div>
      </motion.div>
    </motion.div>
  );
}

function QueuePresenceArticle(props: ComponentProps<typeof motion.article>) {
  const presence = usePresenceInert();
  return <motion.article {...props} {...presence} />;
}
