import { UI_ROLE } from "@/stores/message-types";
import {
  useContext,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
  type ComponentPropsWithoutRef
} from "react";
import { DoneActionCards } from "@/components/domain/DoneActionCards";
import { Marker, MarkerContent } from "@/components/ui/Marker";
import { Portal } from "@/components/ui/Portal";
import { LeftToRightListBullet, PencilEdit02, Reply } from "@/components/icons";
import { MessageBox } from "@/components/layout/MessageBox";
import { chatDoorDoneAction } from "@/domain/approval/doneAction";
import { ReplyLines } from "@/features/chat/components/MessageReplies";
import { MessageReactButton, MessageReactions } from "@/features/chat/components/MessageReactions";
import { ContinuityMark } from "@/features/chat/lib/continuityMark";
import { selectReplyIndex } from "@/stores/reply-index";
import { sessionByRef } from "@/stores/session-sets";
import { ActionTime } from "@/components/layout/ActionTime";
import { useStore } from "@/stores";
import { openWorkPeek } from "@/actions/workPeek";
import { selectReplyHasWork } from "@/stores/work-peek";
import { editMessage, replyToMessage } from "@/features/chat/lib/messageActions";
import { ICON } from "@/lib/theme/icons";
import { Button } from "@/components/ui/Button";
import { CopyButton } from "@/components/ui/CopyButton";
import { HoverActions } from "@/components/ui/ExpandSheet";
import { answerBlockOwner, messageCopyText } from "@/features/chat/answer-ui/blockHost";
import { formatMessageTime } from "@/lib/format/format";
import {
  slotIn,
  trimmedNameOf,
  type HostedRow,
  type MessageRole
} from "@/features/chat/lib/messageShared";
import { useEventListener } from "@/lib/react/useEventListener";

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
}): React.JSX.Element {
  const side = role === UI_ROLE.user ? "end" : "start";
  const replyTo = useStore((s) => selectReplyIndex(s).quotes.get(id));
  return (
    <MessageBox
      foot={<MessageReactions id={id} />}
      above={
        replyTo !== undefined && replyTo.length > 0 ? (
          <ReplyLines replyTo={replyTo} side={side} />
        ) : undefined
      }
      tray={
        actions && (
          <>
            <MessageActionTray
              side={role === UI_ROLE.user ? "start" : "end"}
              data-message-actions-for={id}
              data-message-actions-role={role}
            >
              <MessageCopyButton id={id} role={role} />
            </MessageActionTray>
            <span className="layout-message-box__swipe-cue" aria-hidden>
              <Reply size={ICON.SM} />
            </span>
          </>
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
}: ComponentPropsWithoutRef<"div"> & { side?: "start" | "end" }): React.JSX.Element {
  return (
    <HoverActions
      placement="side"
      side={side}
      role="group"
      aria-label="Message actions"
      {...attributes}
      className="board-message-actions"
    >
      {children}
    </HoverActions>
  );
}

export function MessageActionsHost({
  scrollRef
}: {
  scrollRef: RefObject<HTMLElement | null>;
}): React.JSX.Element | null {
  const [row, setRow] = useState<HostedRow | undefined>(undefined);
  const current = useRef<HostedRow | undefined>(undefined);
  const inChat = (target: EventTarget | null): target is Node =>
    target instanceof Node && scrollRef.current?.contains(target) === true;
  const fill = (next: HostedRow | undefined, { force }: { readonly force: boolean }) => {
    const shown = current.current;
    if (next === undefined || next.slot === shown?.slot) return;
    const held =
      shown !== undefined &&
      shown.slot.isConnected &&
      (shown.slot.contains(document.activeElement) ||
        shown.slot.querySelector('[aria-expanded="true"]') !== null);
    if (held && !force) return;
    current.current = next;
    setRow(next);
  };
  useEventListener(
    document,
    "pointerover",
    (event) => {
      if (inChat(event.target)) fill(slotIn(event.target), { force: false });
    },
    { passive: true }
  );
  useEventListener(document, "focusin", (event) => {
    if (inChat(event.target)) fill(slotIn(event.target), { force: true });
  });
  if (row === undefined || !row.slot.isConnected) return null;
  return (
    <Portal into={row.slot}>
      <MessageActionButtons key={row.id} id={row.id} role={row.role} />
    </Portal>
  );
}

function MessageCopyButton({ id, role }: { id: string; role: MessageRole }) {
  return (
    <CopyButton
      size="sm"
      tone="faint"
      label={role === UI_ROLE.user ? "Copy message" : "Copy"}
      text={async () => {
        const state = useStore.getState();
        const message = state.messages.get(id);
        if (!message) return "";
        const owner = answerBlockOwner(state.messages, state.order, id);
        return messageCopyText(
          state.currentSessionId,
          owner.messageId,
          message.content,
          owner.blockIndexOffset
        );
      }}
    />
  );
}

function MessageActionButtons({ id, role }: { id: string; role: MessageRole }) {
  const startedAt = useStore((s) => {
    const message = s.messages.get(id);
    return (
      message?.turn?.startedAt ??
      (message?.turnId ? s.messages.get(message.turnId)?.turn?.startedAt : undefined)
    );
  });

  const hasWork = useStore((s) => role === UI_ROLE.assistant && selectReplyHasWork(s, id));

  return (
    <>
      <Button
        iconOnly
        size="sm"
        iconTone="faint"
        onClick={() => replyToMessage(id, role)}
        title="Reply to this message"
      >
        <Reply size={ICON.SM} />
      </Button>
      {role === UI_ROLE.assistant && <MessageReactButton id={id} />}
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
            if (state.currentSessionId !== null && turnId != null)
              openWorkPeek({ sessionId: state.currentSessionId, turnId, replyId: id });
          }}
          title="Show steps"
        >
          <LeftToRightListBullet size={ICON.SM} />
        </Button>
      )}
      {startedAt !== undefined && <MessageTimestamp at={startedAt} />}
    </>
  );
}

export function MessageTimestamp({ at }: { at: number }): React.JSX.Element | null {
  if (!Number.isFinite(at) || at <= 0) return null;
  return <ActionTime>{formatMessageTime(at)}</ActionTime>;
}

export function NewLineFor({
  recordKey: key
}: {
  recordKey: string | undefined | readonly string[];
}): React.JSX.Element | null {
  const mark = useContext(ContinuityMark);
  if (key === undefined || mark.before === null) return null;
  if (typeof key === "string" ? mark.before !== key : !key.includes(mark.before)) return null;
  return <NewLine label={mark.label} />;
}

export function NewLine({ label }: { label: string }): React.JSX.Element {
  return (
    <Marker
      variant="separator"
      role="status"
      className="board-new text-ink! font-medium"
      data-new-line
    >
      <MarkerContent>{label}</MarkerContent>
    </Marker>
  );
}

export function ChatDoorLine({
  verb,
  sessionRef,
  name,
  recordKeys = [],
  fresh = false
}: {
  verb: "Continued in" | "Sent to";
  sessionRef: string | null;
  name: string | undefined;
  recordKeys?: readonly string[];
  fresh?: boolean;
}): React.JSX.Element {
  const liveName = useStore((s) =>
    sessionRef === null ? undefined : trimmedNameOf(sessionByRef(s.sessions, sessionRef))
  );
  const shown = liveName || name?.trim() || "another chat";
  return (
    <>
      <NewLineFor recordKey={recordKeys} />
      <DoneActionCards
        actions={[chatDoorDoneAction(verb, shown, sessionRef)]}
        fresh={fresh}
        recordKeys={recordKeys}
      />
    </>
  );
}
