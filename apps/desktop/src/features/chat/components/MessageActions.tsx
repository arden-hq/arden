import { UI_ROLE } from "@/stores/types";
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
import { RepliesCount, ReplyLines } from "@/features/chat/components/MessageReplies";
import { selectReplyIndex } from "@/stores/reply-index";
import { ActionTime } from "@/components/layout/ActionTime";
import { useStore } from "@/stores";
import { openWorkPeek } from "@/actions/workPeek";
import { selectReplyHasWork } from "@/stores/work-peek";
import { editMessage, replyToMessage } from "@/features/chat/lib/messageActions";
import { ICON } from "@/lib/theme/icons";
import { Button } from "@/components/ui/Button";
import { CopyButton } from "@/components/ui/CopyButton";
import { HoverActions } from "@/components/ui/ExpandSheet";
import { messageCopyText } from "@/features/chat/answer-ui/blockValues";
import { formatMessageTime } from "@/lib/format/format";

type MessageRole = typeof UI_ROLE.user | typeof UI_ROLE.assistant;

export function MessageFrame({
  id,
  role,
  actions = true,
  children
}: {
  readonly id: string;
  readonly role: MessageRole;
  readonly actions?: boolean;
  readonly children: ReactNode;
}) {
  const side = role === UI_ROLE.user ? "end" : "start";
  const replyTo = useStore((s) => selectReplyIndex(s).quotes.get(id));
  return (
    <MessageBox
      above={
        replyTo !== undefined && replyTo.length > 0 ? (
          <ReplyLines replyTo={replyTo} side={side} />
        ) : undefined
      }
      below={<RepliesCount id={id} side={side} />}
      tray={
        actions && (
          <MessageActionTray
            side={role === UI_ROLE.user ? "start" : "end"}
            data-message-actions-for={id}
            data-message-actions-role={role}
          />
        )
      }
    >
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
  if (!slot || (role !== UI_ROLE.user && role !== UI_ROLE.assistant)) return undefined;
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

  // Any reply with work behind it shows its steps: what Arden did since the reply before it.
  const hasWork = useStore((s) => role === UI_ROLE.assistant && selectReplyHasWork(s, id));

  return (
    <>
      <CopyButton
        size="sm"
        tone="faint"
        label={role === UI_ROLE.user ? "Copy message" : "Copy"}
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
      {role === UI_ROLE.user && (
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
      {hasWork && (
        <Button
          iconOnly
          size="sm"
          iconTone="faint"
          onClick={() => {
            const state = useStore.getState();
            const turnId = state.messages.get(id)?.turnId;
            if (state.currentSessionId !== null && turnId !== undefined)
              openWorkPeek({ sessionId: state.currentSessionId, turnId, replyId: id });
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

export function MessageTimestamp({ at, role = "assistant" }: { at: number; role?: MessageRole }) {
  if (!Number.isFinite(at) || at <= 0) return null;
  return (
    <ActionTime side={role === UI_ROLE.user ? "start" : "end"}>{formatMessageTime(at)}</ActionTime>
  );
}
