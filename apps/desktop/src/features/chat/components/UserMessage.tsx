import { UI_ROLE } from "@/stores/types";
import { prefetchSession } from "@/actions/prefetch";
import { Bubble, BubbleLabel, MessageContent } from "@/components/layout/MessageContent";
import { chatGroupAttributes } from "@/domain/chat/chatGroups";
import { messageChatGroupMark } from "@/stores/transcript-display";
import { CHAT_ROLE, chatRole } from "@/domain/chat/chatRole";
import { sessionByRef } from "@/stores/session-sets";
import { SEPARATOR } from "@/lib/menu/model";
import { copyEntry } from "@/lib/menu/menuEntries";
import { inlineReferences } from "@/lib/navigation/entityReferences";
import { DestinationLink } from "@/components/domain/DestinationLink";
import { usePreview } from "@/components/domain/preview/usePreview";
import { memo, useCallback, useMemo } from "react";
import type { Skill } from "@arden-hq/protocol/skills";
import { splitAttachedFiles } from "@arden-hq/protocol/chat";
import { SentFileChip } from "@/features/chat/components/AttachedFileChip";
import { Box, MessageCircle, Notebook01, Target, Reply } from "@/components/icons";
import clsx from "clsx";
import { useShallow } from "zustand/react/shallow";
import { useStore } from "@/stores";
import { ClampedText } from "@/components/ui/ClampedText";
import { Markdown } from "@/components/ui/Markdown";
import { ExpandableImage } from "@/components/ui/ExpandableImage";
import { ImageGroup } from "@/components/ui/ImageGroup";
import type { SessionListItem } from "@/api/types";
import { viewSkill } from "@/actions/skills";
import { navigateToSession } from "@/actions/navigation";
import { chatRefsIn, splitMentions } from "@/features/chat/lib/chatMentions";
import { ICON } from "@/lib/theme/icons";
import { MessageFrame } from "@/features/chat/components/MessageActions";
import { ReplyQuote } from "@/features/chat/components/ReplyQuote";
import { useNativeMenu } from "@/lib/menu/nativeContextMenu";
import { copy } from "@/lib/menu/fileMenuItems";
import { addToMessage } from "@/features/chat/lib/composerInsert";
import type { UiMessageImage } from "@/stores";
import {
  SOURCE_FOCUS_SCROLL_CLASS,
  entryAnimation,
  useRoleMessage,
  useSourceFocused
} from "@/features/chat/lib/messageShared";

function ChatInlineToken({ session }: { session: SessionListItem }) {
  const label = (session.name ?? "").trim() || "untitled chat";
  const menuRef = useNativeMenu<HTMLButtonElement>(() => {
    const href = session.public_ref
      ? `arden:session/${encodeURIComponent(session.public_ref)}`
      : null;
    return [
      { id: "open", label: "Open", run: () => void navigateToSession(session.session_id) },
      ...(session.public_ref ? addToMessage({ session }) : []),
      ...(href ? [SEPARATOR, copyEntry("copy-link", "Copy link", href)] : []),
      { id: "copy-name", label: "Copy name", run: () => copy(label) }
    ];
  });
  const preview = usePreview(
    { kind: "session", ref: session.public_ref ?? session.session_id },
    { label, warm: () => void prefetchSession(session.session_id) }
  );
  const previewRef = preview.triggerProps.ref;
  const ref = useCallback(
    (element: HTMLButtonElement | null) => {
      previewRef(element);
      const dispose = menuRef(element);
      return () => {
        previewRef(null);
        dispose?.();
      };
    },
    [menuRef, previewRef]
  );
  return (
    <>
      <button
        type="button"
        onClick={() => void navigateToSession(session.session_id)}
        className="inline-flex max-w-full items-baseline gap-1.5 align-baseline text-ink-soft font-medium hover:text-ink transition-colors"
        {...preview.triggerProps}
        ref={ref}
      >
        <MessageCircle size={ICON.SM} className="relative top-[1px] shrink-0" />
        <span className="underline decoration-[color-mix(in_oklab,currentColor_30%,transparent)] underline-offset-2 hover:decoration-current">
          {label}
        </span>
      </button>
      {preview.card}
    </>
  );
}

function SkillInlineToken({ skill }: { skill: Skill }) {
  const menuRef = useNativeMenu<HTMLButtonElement>(() => [
    { id: "open", label: "Open skill", run: () => void viewSkill(skill.name) },
    { id: "copy-name", label: "Copy name", run: () => copy(skill.name) }
  ]);
  return (
    <button
      ref={menuRef}
      type="button"
      onClick={() => void viewSkill(skill.name)}
      title={skill.name}
      className="inline-flex max-w-full items-baseline gap-1.5 align-baseline text-ink-soft font-medium hover:text-ink transition-colors"
    >
      <Box size={ICON.SM} className="relative top-[1px] shrink-0" />
      <span className="capitalize underline decoration-[color-mix(in_oklab,currentColor_30%,transparent)] underline-offset-2 hover:decoration-current">
        {skill.name.replace(/[_-]/g, " ")}
      </span>
    </button>
  );
}

function ChatTaskMessageBubble({ request }: { request: string }) {
  return (
    <Bubble kind="task-request">
      <BubbleLabel kind="task">
        <Target size={ICON.XS} />
        <span>Keep working on</span>
      </BubbleLabel>
      <div className="whitespace-pre-wrap">{request}</div>
    </Bubble>
  );
}

function imageSource(image: UiMessageImage): string {
  switch (image.mediaType) {
    case "image/png":
      return `data:image/png;base64,${image.data}`;
    case "image/jpeg":
      return `data:image/jpeg;base64,${image.data}`;
  }
}

const UserMessageImages = memo(function UserMessageImages({
  images
}: {
  images: UiMessageImage[];
}) {
  const sources = useMemo(() => images.map(imageSource), [images]);
  return (
    <ImageGroup>
      <div className="board-user__images flex flex-wrap justify-end">
        {sources.map((src, index) => (
          <ExpandableImage
            key={index}
            src={src}
            alt={`Attached image ${index + 1} of ${images.length}`}
            className="image-edge max-h-[180px] max-w-[220px] object-cover"
          />
        ))}
      </div>
    </ImageGroup>
  );
});

function mentionSegmentsOf(content: string, skills: Skill[], sessions: SessionListItem[]) {
  const references = inlineReferences(content);
  if (references.length === 0) return splitMentions(content, skills, sessions);
  const pieces = references.flatMap((reference, index) => {
    const before = content.slice(references[index - 1]?.end ?? 0, reference.start);
    return [
      ...(splitMentions(before, skills, sessions) ?? [before]),
      { kind: "reference" as const, reference }
    ];
  });
  const tail = content.slice(references.at(-1)?.end ?? 0);
  const segments = [...pieces, ...(splitMentions(tail, skills, sessions) ?? [tail])];
  return segments.some((segment) => typeof segment !== "string" && segment.kind !== "reference")
    ? segments
    : null;
}

const USER_MESSAGE_LINES = 20;

const NO_SESSIONS: SessionListItem[] = [];

export const UserMessage = memo(function UserMessage({ id }: { id: string }) {
  const message = useRoleMessage(id, UI_ROLE.user);
  const skills = useStore((s) => s.skills);
  const sourceFocused = useSourceFocused(id);
  const foldKey = `message:${id}`;
  const foldOpen = useStore((s) => s.turnUi.get(foldKey)?.open ?? false);
  const setTurnUi = useStore((s) => s.setTurnUi);
  const held = useMemo(
    () => ({ open: foldOpen, onOpenChange: (open: boolean) => setTurnUi(foldKey, { open }) }),
    [foldOpen, foldKey, setTurnUi]
  );
  const sent = useMemo(() => splitAttachedFiles(message?.content ?? ""), [message?.content]);
  const content = sent.text;
  const refs = useMemo(() => chatRefsIn(content), [content]);
  const sessions = useStore(
    useShallow((s) =>
      refs.size === 0
        ? NO_SESSIONS
        : s.sessions.filter((row) => row.public_ref != null && refs.has(row.public_ref))
    )
  );

  const mentionSegments = useMemo(
    () => mentionSegmentsOf(content, skills, sessions),
    [content, skills, sessions]
  );
  const taskRequest = useMemo(() => {
    const match = content.match(/^\/goal\s+([\s\S]+)$/);
    return match?.[1]?.trim() ?? null;
  }, [content]);

  if (!message) return null;

  const visibleText = taskRequest ?? content;
  const showBubble = visibleText.trim().length > 0 || Boolean(mentionSegments);
  const images = message.images ?? [];
  const files = sent.files;
  const hasContent = images.length > 0 || files.length > 0 || Boolean(taskRequest) || showBubble;

  return (
    <article
      className={clsx(
        "board-user group flex flex-col items-end",
        entryAnimation(message, "board-arrive"),
        sourceFocused && SOURCE_FOCUS_SCROLL_CLASS
      )}
      {...chatRole(CHAT_ROLE.user)}
      {...chatGroupAttributes(messageChatGroupMark(message))}
      data-id={id}
      data-reveal-scope
      data-source-focus={sourceFocused ? "true" : undefined}
      data-source-index={message.sourceIndex}
    >
      {message.forwardedFrom && <ForwardedOrigin source={message.forwardedFrom} />}
      {hasContent && (
        <MessageFrame
          id={id}
          role="user"
          kind={message.replyTo && showBubble && !taskRequest ? "reply" : "plain"}
        >
          <MessageContent>
            {!showBubble &&
              message.replyTo?.map((quoted) => (
                <ReplyQuote
                  key={`${quoted.messageId}:${quoted.content}`}
                  replyTo={quoted}
                  placement="standalone"
                />
              ))}
            {images.length > 0 && <UserMessageImages images={images} />}
            {files.length > 0 && (
              <div className="board-user__files">
                {files.map((file) => (
                  <SentFileChip
                    key={file.path}
                    name={file.name}
                    path={file.path}
                    directory={file.directory}
                  />
                ))}
              </div>
            )}
            {taskRequest ? (
              <ChatTaskMessageBubble request={taskRequest} />
            ) : (
              showBubble && (
                <Bubble kind="user">
                  {message.replyTo?.map((quoted) => (
                    <ReplyQuote key={`${quoted.messageId}:${quoted.content}`} replyTo={quoted} />
                  ))}
                  {message.recipe && <RecipeLine name={message.recipe} />}
                  <ClampedText lines={USER_MESSAGE_LINES} held={held}>
                    {mentionSegments ? (
                      <div className="whitespace-pre-wrap">
                        {mentionSegments.map((segment, i) => {
                          if (typeof segment === "string") return <span key={i}>{segment}</span>;
                          switch (segment.kind) {
                            case "reference":
                              return (
                                <DestinationLink
                                  key={i}
                                  href={segment.reference.href}
                                  destinationRef={segment.reference.destination}
                                >
                                  {segment.reference.label}
                                </DestinationLink>
                              );
                            case "skill":
                              return <SkillInlineToken key={i} skill={segment.skill} />;
                            case "chat":
                              return <ChatInlineToken key={i} session={segment.session} />;
                          }
                        })}
                      </div>
                    ) : (
                      <Markdown content={visibleText} className="typeset-verbatim" />
                    )}
                  </ClampedText>
                </Bubble>
              )
            )}
          </MessageContent>
        </MessageFrame>
      )}
    </article>
  );
});

function ForwardedOrigin({ source }: { source: { sessionRef: string } }) {
  const title = useStore((s) => sessionByRef(s.sessions, source.sessionRef)?.name?.trim());
  return (
    <div className="chat-relation" role="note">
      <Reply size={ICON.XS} aria-hidden />
      <span>Forwarded from</span>
      <DestinationLink
        destinationRef={{ kind: "session", session_ref: source.sessionRef }}
        href={`arden:session/${source.sessionRef}`}
        className="chat-relation__name"
      >
        {title || "another chat"}
      </DestinationLink>
    </div>
  );
}

function RecipeLine({ name }: { name: string }) {
  const title = useStore((s) => s.skills.find((skill) => skill.name === name)?.recipe?.title);
  return (
    <BubbleLabel kind="recipe">
      <Notebook01 size={ICON.XS} aria-hidden />
      {title ?? name}
    </BubbleLabel>
  );
}
