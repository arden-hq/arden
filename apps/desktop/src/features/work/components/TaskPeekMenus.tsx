import { useRef, useState } from "react";
import { nameText, type SessionName } from "@arden-hq/protocol/sessions";
import type { TokenCap } from "@arden-hq/protocol/settings";
import {
  HOME_CHAT,
  TASK_CHANGE,
  TASK_NEXT_ATTEMPT,
  TASK_SPACE,
  TASK_STATUS,
  type SpaceTask,
  type TaskChange
} from "@arden-hq/protocol/spaces/work";
import { taskMenuEntries } from "@/actions/taskMenu";
import { Check, MessageSquare, MoreHorizontal } from "@/components/icons";
import { TaskMenuActions, TaskMenuList, TaskMenuPanel } from "@/components/layout/TaskPeekLayout";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { Button } from "@/components/ui/Button";
import { ContextMenuRows } from "@/components/ui/ContextMenuRows";
import { contextMenuViews } from "@/components/ui/contextMenuViews";
import { InlineError } from "@/components/ui/InlineError";
import { Input } from "@/components/ui/Input";
import { ListRow } from "@/components/ui/ListRow";
import { NestedViews } from "@/components/ui/NestedViews";
import { SearchInput } from "@/components/ui/SearchInput";
import { Skeleton } from "@/components/ui/Skeleton";
import { isListedChat } from "@/domain/chat/sessionPresentation";
import type { WorkState } from "@/domain/work/workState";
import { useMutationState } from "@/hooks/useMutationState";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import { sessionPages, useSessionPage, type SessionPageKey } from "@/stores/session-pages";
import { selectMainSpaceId } from "@/stores/session-space";
import { moveTaskToChat } from "@/stores/tasks";
import { sameTokenCap, taskRunning, taskTokenCapChoices, type TaskRun } from "../lib/taskPeek";

export function TaskPeekMenu({
  item,
  state,
  run,
  locked,
  stopLocked,
  update,
  stop,
  openSource,
  openActivity,
  openRun,
  addFile
}: {
  readonly item: SpaceTask;
  readonly state: WorkState;
  readonly run: TaskRun | undefined;
  readonly locked: boolean;
  readonly stopLocked: boolean;
  readonly update: (changes: ReadonlyArray<TaskChange>) => Promise<void>;
  readonly stop: () => Promise<void>;
  readonly openSource: () => void;
  readonly openActivity: () => void;
  readonly openRun: () => void;
  readonly addFile: () => void;
}): React.JSX.Element {
  const [wakeDate, setWakeDate] = useState("");
  const [wakeError, setWakeError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuDepth, setMenuDepth] = useState(0);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const wakeAt = item.next_attempt.kind === TASK_NEXT_ATTEMPT.at ? item.next_attempt.at : null;
  const wakeTitle = "Wake date";

  const closeMenu = () => {
    setMenuOpen(false);
    setWakeError(null);
  };

  const menuEntries = taskMenuEntries({
    item,
    state,
    running: taskRunning(run) && !stopLocked,
    surface: "peek",
    mutable: !locked,
    handlers: {
      change: (changes) => void update(changes),
      stop: () => void stop(),
      openSource
    },
    local: [
      ...(run !== undefined
        ? [
            { id: "activity", label: "Activity", run: openActivity },
            { id: "transcript", label: "Open transcript", run: openRun }
          ]
        : []),
      { id: "add-file", label: "Add file", disabled: locked, run: addFile },
      {
        id: "wake",
        label: wakeTitle,
        disabled: locked,
        keepOpen: true,
        run: () => {
          setWakeError(null);
          const date = wakeAt === null ? null : new Date(wakeAt);
          setWakeDate(
            date
              ? new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
                  .toISOString()
                  .slice(0, 16)
              : ""
          );
        }
      },
      {
        id: "token-cap",
        label: "Token cap",
        disabled: locked,
        keepOpen: true,
        run: () => undefined
      },
      {
        id: "move",
        label: "Move to chat",
        disabled: locked,
        keepOpen: true,
        run: () => undefined
      }
    ]
  });

  const setCap = (next: TokenCap) => {
    closeMenu();
    if (!sameTokenCap(next, item.token_budget))
      void update([{ kind: TASK_CHANGE.token_budget, token_budget: next }]);
  };

  return (
    <>
      <Button
        iconOnly
        ref={menuTrigger}
        aria-label="More Task actions"
        title="More"
        active={menuOpen}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((open) => !open)}
      >
        <MoreHorizontal size={ICON.MD} />
      </Button>
      <AnchoredPopover
        open={menuOpen}
        onClose={closeMenu}
        anchor={menuTrigger}
        align="end"
        variant="menu"
        ariaLabel="Task actions"
        holdsForm={menuDepth > 0}
      >
        <NestedViews
          onDepthChange={setMenuDepth}
          views={[
            {
              id: "wake",
              title: wakeTitle,
              kind: "menu-form",
              render: () => (
                <TaskMenuPanel>
                  <form
                    className="grid gap-2.5"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const timestamp = new Date(wakeDate).getTime();
                      if (Number.isFinite(timestamp) && timestamp > Date.now()) {
                        setWakeError(null);
                        void update([
                          {
                            kind: TASK_CHANGE.next_attempt,
                            next_attempt: {
                              kind: TASK_NEXT_ATTEMPT.at,
                              at: new Date(timestamp).toISOString()
                            }
                          },
                          ...(item.status === TASK_STATUS.deferred
                            ? []
                            : [{ kind: TASK_CHANGE.status, status: TASK_STATUS.deferred } as const])
                        ]);
                        closeMenu();
                      } else {
                        setWakeError("Choose a future date.");
                      }
                    }}
                  >
                    <Input
                      type="datetime-local"
                      label="Wake date"
                      value={wakeDate}
                      required
                      error={wakeError ?? undefined}
                      disabled={locked}
                      onChange={(event) => {
                        setWakeDate(event.target.value);
                        if (wakeError !== null) setWakeError(null);
                      }}
                    />
                    <TaskMenuActions>
                      <Button type="submit" size="sm" variant="primary" disabled={locked}>
                        Save date
                      </Button>
                      {wakeAt !== null && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={locked}
                          onClick={() => {
                            void update([
                              {
                                kind: TASK_CHANGE.next_attempt,
                                next_attempt: { kind: TASK_NEXT_ATTEMPT.none }
                              }
                            ]);
                            closeMenu();
                          }}
                        >
                          Remove date
                        </Button>
                      )}
                    </TaskMenuActions>
                  </form>
                </TaskMenuPanel>
              )
            },
            {
              id: "token-cap",
              title: "Token cap",
              kind: "menu-form",
              render: (openView) => (
                <ContextMenuRows
                  entries={taskTokenCapChoices(item.token_budget, locked, setCap)}
                  onClose={closeMenu}
                  openView={openView}
                />
              )
            },
            {
              id: "move",
              title: "Move to chat",
              kind: "menu-form",
              render: () => <MoveChatMenuView task={item} mutable={!locked} onDone={closeMenu} />
            },
            ...contextMenuViews(menuEntries, { onClose: closeMenu })
          ]}
        >
          {(openView) => (
            <div className="w-47">
              <ContextMenuRows entries={menuEntries} onClose={closeMenu} openView={openView} />
            </div>
          )}
        </NestedViews>
      </AnchoredPopover>
    </>
  );
}

const chatLabel = (session: { readonly name: SessionName }): string =>
  nameText(session.name) || "Untitled Chat";

function MoveChatMenuView({
  task,
  mutable,
  onDone
}: {
  readonly task: SpaceTask;
  readonly mutable: boolean;
  readonly onDone: () => void;
}) {
  const mainId = useStore(selectMainSpaceId);
  const spaceId = task.space.kind === TASK_SPACE.space ? task.space.space_id : mainId;
  if (spaceId === null) {
    return (
      <TaskMenuPanel>
        <Skeleton height="2rem" />
      </TaskMenuPanel>
    );
  }
  return (
    <MoveChatList task={task} pageKey={`space:${spaceId}`} mutable={mutable} onDone={onDone} />
  );
}

function MoveChatList({
  task,
  pageKey,
  mutable,
  onDone
}: {
  readonly task: SpaceTask;
  readonly pageKey: SessionPageKey;
  readonly mutable: boolean;
  readonly onDone: () => void;
}) {
  const [query, setQuery] = useState("");
  const { busy, error, run } = useMutationState();
  const sessions = useStore((state) => state.sessions);
  const page = useSessionPage(pageKey, 11);
  const homeId = task.home_chat.kind === HOME_CHAT.chat ? task.home_chat.session_id : null;
  const available = sessions
    .filter(isListedChat)
    .filter((session) =>
      chatLabel(session).toLocaleLowerCase().includes(query.toLocaleLowerCase())
    );

  const choose = (sessionId: string) => {
    if (!mutable || busy || sessionId === homeId) {
      onDone();
      return;
    }
    void run(
      async () => {
        await moveTaskToChat({ itemId: task.item_id, sessionId });
        onDone();
      },
      (cause) =>
        `Couldn’t move the Task. ${reportActionFailure("move Task to chat", cause, {
          context: { itemId: task.item_id, sessionId }
        })}`
    );
  };

  return (
    <TaskMenuPanel>
      <SearchInput
        ariaLabel="Find a chat"
        placeholder="Find a chat…"
        value={query}
        onChange={setQuery}
        autoFocus
      />
      <TaskMenuList>
        {available.map((session) => {
          const active = session.session_id === homeId;
          return (
            <ListRow
              key={session.session_id}
              as="button"
              selected={active}
              disabled={!mutable || busy}
              lead={
                <MessageSquare
                  size={ICON.XS}
                  aria-hidden
                  className={active ? "text-ink" : "text-muted"}
                />
              }
              label={chatLabel(session)}
              end={
                active
                  ? {
                      kind: "value",
                      node: <Check size={ICON.XS} aria-hidden className="text-ink" />
                    }
                  : undefined
              }
              onClick={() => choose(session.session_id)}
            />
          );
        })}
      </TaskMenuList>
      {page.status.kind === LOAD_PHASE.loading && <Skeleton height="2rem" />}
      {page.status.kind === LOAD_PHASE.error && (
        <InlineError onRetry={() => void sessionPages.load(pageKey)}>
          Couldn’t load Chats.
        </InlineError>
      )}
      {page.status.kind === LOAD_PHASE.ready && available.length === 0 && (
        <p className="m-0 text-muted text-metadata">
          {query ? "No matching Chats." : "No other Chats in this Space."}
        </p>
      )}
      {page.cursor && (
        <Button
          size="xs"
          variant="ghost"
          disabled={page.status.kind === LOAD_PHASE.loading}
          onClick={() => void sessionPages.load(pageKey)}
        >
          Load more Chats
        </Button>
      )}
      {error && <InlineError>{error}</InlineError>}
    </TaskMenuPanel>
  );
}
