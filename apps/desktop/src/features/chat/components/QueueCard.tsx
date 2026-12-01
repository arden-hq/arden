import { BareButton, Button } from "@/components/ui/Button";
import { CloseButton } from "@/components/ui/CloseButton";
import { withFileNames } from "@arden-hq/protocol/chat";
import { isImeKey } from "@/lib/dom/keyboard";
import { shortcutCaps } from "@/lib/shell/shortcuts";
import { Tooltip } from "@/components/ui/Tooltip";
import { memo, useRef, useState, type ComponentProps } from "react";
import { AnimatePresence, motion, useAnimationControls, useIsPresent } from "motion/react";
import { usePresenceInert } from "@/lib/motion/presence";
import { useShallow } from "zustand/react/shallow";
import { ArrowTurnForward, ChevronDown, PencilEdit02 } from "@/components/icons";
import {
  cancelQueuedMessageUndoable,
  moveQueuedMessage,
  sendQueuedMessageNow
} from "@/actions/queued-messages";
import { fetchQueuedMessages } from "@/actions/queue";
import { useStore, type QueuedMessage } from "@/stores";
import { QUEUED_STATUS } from "@/stores/queue-types";
import { selectDraft, selectPendingFiles, selectPendingImages } from "@/stores/composer-draft";
import { ICON } from "@/lib/theme/icons";
import { MotionMark } from "@/components/ui/MotionMark";
import { EXIT_FAST, SPRING_BUMP, SPRING_DISCLOSURE } from "@/lib/motion/tokens";
import { isWaitingQueuedMessage } from "@/features/chat/lib/messageShared";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { useLatest } from "@/lib/react/useLatest";
import { useCardChord } from "@/features/chat/hooks/useCardChord";
import { countOf } from "@arden-hq/std/count";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useEventListener } from "@/lib/react/useEventListener";
import { useVisibilityPoll } from "@/lib/react/useVisibilityPoll";
import { useMirror } from "@/lib/react/useMirror";
import { haptic } from "@/lib/desktop/haptics";
import { withCssVars } from "@/lib/dom/cssVars";
import "@/components/layout/lead.css";

const QUEUE_MIRROR_MS = 2000;
const QUEUE_ITEM_HEIGHT_PX = 44;
const QUEUE_COMPOSER_GAP_PX = 8;
const QUEUE_STACK_PEEK_PX = 12;
const QUEUE_STACK_SCALE_STEP = 0.05;
const QUEUE_STACK_GAP_PX = 8;
const QUEUE_STACK_MAX_PEEKS = 2;
const QUEUE_SPRING = SPRING_DISCLOSURE;
const queueStackExtentPx = (total: number): number =>
  total <= 0
    ? 0
    : QUEUE_ITEM_HEIGHT_PX +
      Math.min(total - 1, QUEUE_STACK_MAX_PEEKS) * QUEUE_STACK_PEEK_PX +
      QUEUE_COMPOSER_GAP_PX;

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
  useVisibilityPoll(
    () => (sessionId === null ? undefined : fetchQueuedMessages(sessionId)),
    sessionId !== null && waiting ? QUEUE_MIRROR_MS : null,
    { runNow: false, restartOn: [sessionId] }
  );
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
  const lastDragSlotRef = useRef<number | null>(null);
  const queueLengthRef = useLatest(stackCount);

  const isTouch = useMediaQuery("(hover: none)");
  const [tapExpanded, setTapExpanded] = useState(false);
  const stackChanged = useDepsChanged([stackCount]);
  if (stackChanged && stackCount === 0) setTapExpanded(false);

  const stackExpanded =
    stackHovered || stackFocused || pointerDownId !== null || draggingId !== null || tapExpanded;
  const slotY = (index: number) => -index * (QUEUE_ITEM_HEIGHT_PX + QUEUE_STACK_GAP_PX);

  const stackBump = useAnimationControls();
  const previousCountRef = useRef(stackCount);
  useMirror(
    stackCount,
    (count) => {
      const previous = previousCountRef.current;
      previousCountRef.current = count;
      if (count > previous && previous > 0 && !stackExpanded) {
        stackBump.set({ y: -7 });
        void stackBump.start({ y: 0, transition: SPRING_BUMP });
      }
    },
    { restartOn: [stackBump] }
  );

  const dragActive = pointerDownId !== null && isPresent;
  const releasePointer = () => {
    if (lastDragSlotRef.current !== null) haptic("levelChange");
    lastDragSlotRef.current = null;
    setPointerDownId(null);
    setDraggingId(null);
  };
  useEventListener(
    window,
    "pointermove",
    (event) => {
      const element = stackRef.current;
      if (!element || !pointerDownId) return;
      const rect = element.getBoundingClientRect();
      const fromBottom = rect.bottom - event.clientY;
      const slot = Math.max(
        0,
        Math.min(
          queueLengthRef.current - 1,
          Math.floor(fromBottom / (QUEUE_ITEM_HEIGHT_PX + QUEUE_STACK_GAP_PX))
        )
      );
      if (draggingId === null) {
        if (Math.abs(event.clientY - dragStartYRef.current) < 4) return;
        setDraggingId(pointerDownId);
        lastDragSlotRef.current = slot;
        haptic("alignment");
      } else if (lastDragSlotRef.current !== slot) {
        lastDragSlotRef.current = slot;
        haptic("alignment");
      }
      moveQueuedMessage(pointerDownId, slot);
      const minY = -(queueLengthRef.current - 1) * (QUEUE_ITEM_HEIGHT_PX + QUEUE_STACK_GAP_PX);
      setDragY(Math.max(minY, Math.min(0, event.clientY - rect.bottom + QUEUE_ITEM_HEIGHT_PX / 2)));
    },
    { enabled: dragActive }
  );
  useEventListener(window, "pointerup", releasePointer, { enabled: dragActive });
  useEventListener(window, "pointercancel", releasePointer, { enabled: dragActive });

  return (
    <motion.div
      className="relative reading-column"
      {...presence}
      initial={{ height: 0 }}
      animate={{ height: queueStackExtentPx(stackCount) }}
      exit={{ height: 0, transition: EXIT_FAST }}
      transition={QUEUE_SPRING}
    >
      <motion.div
        ref={stackRef}
        className="absolute right-0 bottom-2 left-0 z-[var(--z-raised)] pointer-events-auto"
        role="list"
        aria-label="Queued messages"
        initial={{ opacity: 0, "--queue-item-height": `${QUEUE_ITEM_HEIGHT_PX}px` }}
        animate={{
          opacity: 1,
          "--queue-item-height": `${QUEUE_ITEM_HEIGHT_PX}px`,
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
        <motion.div animate={stackBump} className="absolute inset-0">
          {isTouch && stackExpanded && (
            <BareButton
              className="absolute bottom-0 left-0 w-10 text-muted p-0 rounded-control"
              data-lead="row"
              style={{
                ...withCssVars({ "--lead-height": "var(--queue-item-height)" }),
                zIndex: 201
              }}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                setTapExpanded(false);
              }}
              aria-label="Collapse queued messages"
              title="Collapse queued messages"
            >
              <ChevronDown size={ICON.MD} />
            </BareButton>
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
                (message.images.length > 0 ? countOf(message.images.length, "attachment") : "");

              return (
                <QueuePresenceArticle
                  key={message.clientId}
                  role="listitem"
                  className="group/qi board-queue-stack__item absolute right-10 bottom-0 left-10 flex items-center gap-2 overflow-hidden text-ink origin-bottom select-none active:cursor-grabbing!"
                  data-plate="queued"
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
                  {message.images.length > 0 && (
                    <span
                      className="board-queue-stack__thumbnails flex flex-none items-center gap-1 [&>:is(img,span)]:size-7 [&>:is(img,span)]:grid [&>:is(img,span)]:place-items-center [&>:is(img,span)]:object-cover [&>:is(img,span)]:rounded-tag [&>:is(img,span)]:bg-[color-mix(in_oklab,var(--background)_40%,transparent)] [&>:is(img,span)]:shadow-[inset_0_0_0_1px_var(--line)] [&>span]:type-meta-strong [&>span]:tabular-nums"
                      aria-hidden
                    >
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
                  {index === 0 && message.status !== QUEUED_STATUS.failed && (
                    <MotionMark motion="queue" size={ICON.SM} className="text-muted" />
                  )}
                  <Tooltip
                    label={failedReasonOf(message)}
                    disabled={failedReasonOf(message) === ""}
                  >
                    <strong
                      className={`min-w-0 flex-1 truncate text-label font-medium [letter-spacing:var(--tracking-heading)] ${message.status === QUEUED_STATUS.failed ? "text-danger" : ""}`}
                    >
                      {content}
                    </strong>
                  </Tooltip>
                  <span className="hidden group-hover/qi:flex group-focus-within/qi:flex [@media(hover:none)]:flex flex-none items-center gap-1 text-muted [&>button]:size-8 [&>button]:flex [&>button]:items-center [&>button]:justify-center [&>button]:rounded-control [&>button]:text-inherit [&>button]:transition-colors [&>button]:duration-[var(--motion-snap)] [&>button]:ease-[var(--smooth-out)] [&>button:hover]:text-ink [&>button:hover]:bg-state-hover-bg [&>button:focus-visible]:text-ink [&>button:focus-visible]:bg-state-hover-bg [&>button:disabled]:pointer-events-none">
                    <Tooltip label="Send now" shortcut={shortcutCaps("steerRun")}>
                      <Button
                        variant="bare"
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                          event.stopPropagation();
                          void sendQueuedMessageNow(message.clientId);
                        }}
                        aria-label="Send queued message now"
                        aria-keyshortcuts="Meta+Enter Control+Enter"
                      >
                        <ArrowTurnForward size={ICON.SM} />
                      </Button>
                    </Tooltip>
                    <Button
                      variant="bare"
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation();
                        onEdit(message);
                      }}
                      aria-label="Edit queued message"
                      title="Edit queued message"
                    >
                      <PencilEdit02 size={ICON.SM} />
                    </Button>
                    <CloseButton
                      glyph="sm"
                      variant="bare"
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation();
                        cancelQueuedMessageUndoable(message.clientId, {
                          title: "Removed from the queue"
                        });
                      }}
                      aria-label="Remove queued message"
                      title="Remove from queue"
                    />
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

function failedReasonOf(message: QueuedMessage): string {
  return message.status === QUEUED_STATUS.failed ? (message.failedReason ?? "") : "";
}
