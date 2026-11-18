import {
  useEffect,
  useState,
  type ReactNode,
  type RefObject,
  type ComponentPropsWithoutRef
} from "react";
import { createPortal } from "react-dom";
import { LeftToRightListBullet, PencilEdit02, Reply } from "@/components/icons";
import { MessageBox } from "@/components/layout/MessageBox";
import { ActionTime } from "@/components/layout/ActionTime";
import { useStore, type State } from "@/stores";
import { openWorkPeek } from "@/actions/workPeek";
import { selectPeekTurnIds, selectTurnSpawnedChildIds, selectTurnSteps } from "@/stores/work-peek";
import { selectTurnWork } from "@/stores/turn-work";
import { hasVisibleTurnWork } from "@/domain/chat/turnWorkVisibility";
import { turnAnswerId } from "@/features/chat/lib/phaseEntryOrder";
import { editMessage, replyToMessage } from "@/features/chat/lib/messageActions";
import { ICON } from "@/lib/theme/icons";
import { Button } from "@/components/ui/Button";
import { CopyButton } from "@/components/ui/CopyButton";
import { HoverActions } from "@/components/ui/ExpandSheet";
import { messageCopyText } from "@/features/chat/answer-ui/blockValues";
import { formatMessageTime } from "@/lib/format/format";

type MessageRole = "user" | "assistant";

export function MessageFrame({
  id,
  role,
  actions = true,
  kind = "plain",
  children
}: {
  readonly id: string;
  readonly role: MessageRole;
  readonly actions?: boolean;
  readonly kind?: "plain" | "reply";
  readonly children: ReactNode;
}) {
  return (
    <MessageBox kind={kind}>
      {actions && (
        <MessageActionTray
          side={role === "user" ? "start" : "end"}
          data-message-actions-for={id}
          data-message-actions-role={role}
        />
      )}
      {children}
    </MessageBox>
  );
}

export function MessageActionTray({
  side = "end",
  children,
  ...attributes
}: ComponentPropsWithoutRef<"div"> & { side?: "start" | "end" }) {
  return (
    <HoverActions
      placement="edge"
      side={side}
      tabIndex={0}
      role="group"
      aria-label="Message actions"
      {...attributes}
      className="board-message-actions focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)]"
    >
      {children}
    </HoverActions>
  );
}

interface HostedRow {
  readonly slot: HTMLElement;
  readonly id: string;
  readonly role: MessageRole;
}

const slotIn = (target: EventTarget | null): HostedRow | undefined => {
  if (!(target instanceof Element)) return undefined;
  const message = target.closest<HTMLElement>(".board-assistant, .board-user");
  const id = message?.dataset.id;
  if (message === null || id === undefined) return undefined;
  const slot = message.querySelector<HTMLElement>(`[data-message-actions-for="${CSS.escape(id)}"]`);
  const role = slot?.dataset.messageActionsRole;
  if (!slot || (role !== "user" && role !== "assistant")) return undefined;
  return { slot, id, role };
};

export function MessageActionsHost({ scrollRef }: { scrollRef: RefObject<HTMLElement | null> }) {
  const [row, setRow] = useState<HostedRow | undefined>(undefined);
  useEffect(() => {
    const inChat = (target: EventTarget | null): target is Node =>
      target instanceof Node && scrollRef.current?.contains(target) === true;
    let current: HostedRow | undefined;
    const fill = (next: HostedRow | undefined, { force }: { readonly force: boolean }) => {
      if (next === undefined || next.slot === current?.slot) return;
      const held =
        current !== undefined &&
        current.slot.isConnected &&
        (current.slot.contains(document.activeElement) ||
          current.slot.querySelector('[aria-expanded="true"]') !== null);
      if (held && !force) return;
      current = next;
      setRow(next);
    };
    const onPointer = (event: PointerEvent) => {
      if (inChat(event.target)) fill(slotIn(event.target), { force: false });
    };
    const onFocus = (event: FocusEvent) => {
      if (inChat(event.target)) fill(slotIn(event.target), { force: true });
    };
    document.addEventListener("pointerover", onPointer, { passive: true });
    document.addEventListener("focusin", onFocus);
    return () => {
      document.removeEventListener("pointerover", onPointer);
      document.removeEventListener("focusin", onFocus);
    };
  }, [scrollRef]);
  if (row === undefined || !row.slot.isConnected) return null;
  return createPortal(<MessageActionButtons key={row.id} id={row.id} role={row.role} />, row.slot);
}

function MessageActionButtons({ id, role }: { id: string; role: MessageRole }) {
  const startedAt = useStore((s) => {
    const message = s.messages.get(id);
    return (
      message?.turn?.startedAt ??
      (message?.turnId ? s.messages.get(message.turnId)?.turn?.startedAt : undefined)
    );
  });

  const stepsTurnId = useStore((s) =>
    role === "assistant" ? answeredTurnWithSteps(s, id) : undefined
  );

  return (
    <>
      <CopyButton
        size="sm"
        tone="faint"
        label={role === "user" ? "Copy message" : "Copy"}
        text={async () => {
          const message = useStore.getState().messages.get(id);
          if (!message) return "";
          return messageCopyText(useStore.getState().currentSessionId, id, message.content);
        }}
      />
      <Button
        iconOnly
        size="sm"
        iconTone="faint"
        onClick={() => replyToMessage(id, role)}
        title="Reply to this message"
      >
        <Reply size={ICON.SM} />
      </Button>
      {role === "user" && (
        <Button
          iconOnly
          size="sm"
          iconTone="faint"
          onClick={() => editMessage(id)}
          title="Edit and resend"
        >
          <PencilEdit02 size={ICON.SM} />
        </Button>
      )}
      {stepsTurnId !== undefined && (
        <Button
          iconOnly
          size="sm"
          iconTone="faint"
          onClick={() => {
            const sessionId = useStore.getState().currentSessionId;
            if (sessionId !== null) openWorkPeek({ sessionId, turnId: stepsTurnId });
          }}
          title="Show steps"
        >
          <LeftToRightListBullet size={ICON.SM} />
        </Button>
      )}
      {startedAt !== undefined && <MessageTimestamp at={startedAt} role={role} />}
    </>
  );
}

/** The turn this message answers when there is work behind it worth showing. The work is the
 *  turn's own and that of the runs before it that left no reply (`selectPeekTurnIds`). */
function answeredTurnWithSteps(state: State, id: string): string | undefined {
  const message = state.messages.get(id);
  const turnId = message?.turnId;
  if (turnId === undefined) return undefined;
  // A helper counts: a turn can hand all its work to one, or answer what earlier ones found.
  const steps =
    selectTurnSteps(state, turnId).length + selectTurnSpawnedChildIds(state, turnId).length;
  // A turn that just ended can still carry the meta it started with (no work counted yet), so
  // steps already in the store count too. A run whose counted work is not paged in yet may
  // hold steps; one that is paged in with none (plumbing only) has nothing to show.
  const unread = selectPeekTurnIds(state, turnId).some((run) => {
    const own = run === turnId ? message?.turn : undefined;
    return (
      hasVisibleTurnWork({ turn: own ?? state.messages.get(run)?.turn }) &&
      selectTurnWork(state, run).page === undefined
    );
  });
  if (steps === 0 && !unread) return undefined;
  const itemIds = state.order.filter((key) => state.messages.get(key)?.turnId === turnId);
  // A turn can end on a commentary line only (its answer comes in a later turn, after a helper
  // reports), so its last assistant message carries the action then.
  const carrier =
    turnAnswerId(itemIds, (key) => state.messages.get(key)) ??
    itemIds.findLast((key) => state.messages.get(key)?.role === "assistant");
  return carrier === id ? turnId : undefined;
}

export function MessageTimestamp({ at, role = "assistant" }: { at: number; role?: MessageRole }) {
  if (!Number.isFinite(at) || at <= 0) return null;
  return <ActionTime side={role === "user" ? "start" : "end"}>{formatMessageTime(at)}</ActionTime>;
}
