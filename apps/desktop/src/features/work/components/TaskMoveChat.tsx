import { useMutationState } from "@/hooks/useMutationState";
import { Section } from "@/components/layout/Layout";
import { useRef, useState } from "react";
import { useScrollFade } from "@/components/ui/scrollFade";
import { Skeleton } from "@/components/ui/Skeleton";
import { nameText, type SessionName } from "@arden-hq/protocol/sessions";
import { HOME_CHAT, TASK_SPACE, type SpaceTask } from "@arden-hq/protocol/spaces/work";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { useStore } from "@/stores";
import { selectMainSpaceId } from "@/stores/session-space";
import { moveTaskToChat } from "@/stores/tasks";
import { sessionPages, useSessionPage, type SessionPageKey } from "@/stores/session-pages";
import { isListedChat } from "@/domain/chat/sessionPresentation";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { InlineError } from "@/components/ui/InlineError";
import { LOAD_PHASE } from "@/lib/data/loadView";

export function TaskMoveChat({
  task,
  mutable,
  choosing,
  onClose
}: {
  task: SpaceTask;
  mutable: boolean;
  choosing: boolean;
  onClose: () => void;
}): React.JSX.Element | null {
  const { busy: pending, error, run } = useMutationState();
  const mainId = useStore(selectMainSpaceId);
  const spaceId = task.space.kind === TASK_SPACE.space ? task.space.space_id : mainId;
  const move = async (sessionId: string) => {
    if (!mutable || pending) return;
    await run(
      async () => {
        await moveTaskToChat({ itemId: task.item_id, sessionId });
        onClose();
      },
      (error) =>
        `Couldn’t move the Task. ${reportActionFailure("move Task to chat", error, {
          context: { itemId: task.item_id, sessionId }
        })}`
    );
  };
  if (!choosing) return null;
  return (
    <Section label="Move to chat" fold>
      {spaceId === null ? (
        <Skeleton height="2rem" />
      ) : (
        <ChatPicker
          task={task}
          pageKey={`space:${spaceId}`}
          disabled={!mutable || pending}
          onChoose={(sessionId) => void move(sessionId)}
          onClose={onClose}
        />
      )}
      {error && <InlineError>{error}</InlineError>}
    </Section>
  );
}

const chatLabel = (session: { readonly name: SessionName }): string =>
  nameText(session.name) || "Untitled Chat";

function ChatPicker({
  task,
  pageKey,
  disabled,
  onChoose,
  onClose
}: {
  task: SpaceTask;
  pageKey: SessionPageKey;
  disabled: boolean;
  onChoose: (sessionId: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const options = useRef<HTMLUListElement>(null);
  useScrollFade(options, true);
  const sessions = useStore((state) => state.sessions);
  const page = useSessionPage(pageKey, 11);
  const chats = sessions.filter(isListedChat);
  const homeId = task.home_chat.kind === HOME_CHAT.chat ? task.home_chat.session_id : null;
  const available = chats.filter(
    (session) =>
      session.session_id !== homeId &&
      chatLabel(session).toLocaleLowerCase().includes(query.toLocaleLowerCase())
  );
  return (
    <div className="[&>*+*]:mt-2">
      <p className="text-muted">
        Choose a Chat. This Task’s questions, approvals and results go there.
      </p>
      <Input
        aria-label="Find a Chat to move the Task to"
        placeholder="Find a Chat…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        autoFocus
      />
      <ul
        ref={options}
        className="list-none my-0 p-0 max-h-50 overflow-y-auto scroll-thin [&_button]:w-full [&_button]:min-h-10 [&_button]:justify-start [&_button]:text-start"
      >
        {available.map((session) => (
          <li key={session.session_id}>
            <Button
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={() => onChoose(session.session_id)}
            >
              {chatLabel(session)}
            </Button>
          </li>
        ))}
      </ul>
      {page.status.kind === LOAD_PHASE.loading && <Skeleton height="2rem" />}
      {page.status.kind === LOAD_PHASE.error && (
        <InlineError onRetry={() => void sessionPages.load(pageKey)}>
          Couldn’t load Chats.
        </InlineError>
      )}
      {page.status.kind === LOAD_PHASE.ready && available.length === 0 && (
        <p className="text-muted">
          {query
            ? "No matching Chats in this list."
            : "Create a Chat in this Space, then move it there."}
        </p>
      )}
      <div className="flex items-center justify-end gap-2">
        {page.cursor && (
          <Button
            size="sm"
            variant="ghost"
            disabled={page.status.kind === LOAD_PHASE.loading}
            onClick={() => void sessionPages.load(pageKey)}
          >
            Load more Chats
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
    </div>
  );
}
