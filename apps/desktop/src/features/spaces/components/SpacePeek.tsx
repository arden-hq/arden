import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { AUTOMATION_CHAT_CHOICE } from "@arden-hq/protocol/automations";
import { nameText, spaceIdOf, type SessionName } from "@arden-hq/protocol/sessions";
import {
  SPACE_CHANGE,
  SPACE_CONVERSATION,
  SPACE_EXPECTED,
  SPACE_INSTRUCTIONS,
  SPACE_INSTRUCTIONS_INPUT,
  type SpaceDetail,
  type SpaceInstructions as SpaceInstructionsState
} from "@arden-hq/protocol/spaces";
import {
  RUN_REF,
  TASK_NEXT_ATTEMPT,
  TASK_RUN,
  type SpaceWorkPage
} from "@arden-hq/protocol/spaces/work";
import { putInComposer } from "@/actions/composer";
import {
  navigateNewChat,
  navigateToAutomations,
  navigateToSession,
  navigateToTaskSource
} from "@/actions/navigation";
import { taskMenuEntries, type TaskMenuHandlers } from "@/actions/taskMenu";
import { generateSpaceInstructions, updateSpaceSettings } from "@/actions/spaces/detail";
import { performSpaceAction, runSpaceAction } from "@/actions/spaces/effects";
import { fetchSpaceDetail } from "@/actions/spaces/records";
import { listSpaceRules } from "@/api/permissions";
import type { SpaceTask } from "@/api/spaces";
import { usePreview } from "@/components/domain/preview/usePreview";
import { AddRule } from "@/components/domain/rules/AddRule";
import {
  PermissionRuleRow,
  type RuleRowChassis
} from "@/components/domain/rules/PermissionRuleRow";
import { RULE_DECISIONS, rulesDeciding, ruleState } from "@/components/domain/rules/ruleGroups";
import { useRuleList } from "@/components/domain/rules/useRuleList";
import { SessionRenameField } from "@/components/domain/session-menu/SessionRenameField";
import { useSessionMenu } from "@/components/domain/session-menu/useSessionMenu";
import { TaskStateGlyph } from "@/components/domain/TaskStateGlyph";
import { ArrowLeft, MessageSquare, Plus, ShieldCheck, Zap } from "@/components/icons";
import { Card, Section, SectionGroup, SurfaceBody, SurfaceHead } from "@/components/layout/Layout";
import { Links, type Link } from "@/components/layout/Links";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import { CardFoot } from "@/components/ui/CardParts";
import { ContextMenu, type ContextMenuPosition } from "@/components/ui/ContextMenu";
import { Disclosure } from "@/components/ui/Disclosure";
import { EmptyLine } from "@/components/ui/EmptyLine";
import { InlineError } from "@/components/ui/InlineError";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import { NestedViews } from "@/components/ui/NestedViews";
import { NoteTextarea } from "@/components/ui/NoteField";
import { PanelRow, PanelRows } from "@/components/ui/PanelRows";
import { rowMenuTriggers, useRowMenu } from "@/components/ui/rowMenu";
import { StatusMark } from "@/components/ui/StatusMark";
import { createTabs } from "@/components/ui/Tabs";
import { PeekSurface } from "@/components/workspace/PeekSurface";
import { useRetainedPeek } from "@/components/workspace/useRetainedPeek";
import { railDot } from "@/components/workspace/RailDot";
import { outcomeLabel } from "@/domain/automation/automationOutcome";
import { chatName, spaceListedChats } from "@/domain/chat/sessionPresentation";
import { spaceActionTarget, spaceActionsOffered } from "@/domain/space/spaceActions";
import { byState, STATE_LABEL, stateOf, taskListGroup } from "@/domain/work/workState";
import { useDefaultApprovalMode } from "@/hooks/useDefaultApprovalMode";
import { useMutationState } from "@/hooks/useMutationState";
import { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { readStoredText, writeStoredText } from "@/lib/data/storage";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { formatRelativeFromNow } from "@/lib/format/format";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useMirror } from "@/lib/react/useMirror";
import { ICON } from "@/lib/theme/icons";
import { showNotice } from "@/lib/toast/toast";
import {
  cancelScheduledPrefetch,
  prefetchSession,
  schedulePrefetchSession
} from "@/session-sync/prefetch";
import { getState, useStore } from "@/stores";
import { useAutomations } from "@/stores/server-lists";
import { sessionPages, useSessionPage, useSessionPageOnOpen } from "@/stores/session-pages";
import { selectUnreadSessionIds, selectWorkingChatIds } from "@/stores/session-sets";
import { selectSpaceKind, selectSpaceWritable } from "@/stores/session-space";
import {
  closeSpacePanel,
  consumeSpacePanelTab,
  useSpacePanelStore,
  type SpacePanelTab
} from "@/stores/space-panel";
import {
  changeTask,
  openTaskPeek,
  stopFailure,
  stopTask,
  useTaskPage,
  useTaskStore
} from "@/stores/tasks";
import { SpaceLoadState } from "./SpaceRoom";
import { useSpacePanelPlaceMoved } from "@/features/spaces/hooks/useSpacePanelPlaceMoved";

const SPACE_TABS: readonly SpacePanelTab[] = ["general", "chats", "tasks", "automations"];
const { Tabs: SpaceTabs, Tab: SpaceTabItem } = createTabs<SpacePanelTab>();
const tabKey = (spaceKey: string) => `arden.desktop.space.${spaceKey}.tab`;
const storedTab = (spaceKey: string): SpacePanelTab =>
  SPACE_TABS.find((tab) => tab === readStoredText(tabKey(spaceKey))) ?? "general";

const SpaceMutationContext = createContext(true);
const useSpaceMutable = (): boolean => useContext(SpaceMutationContext);
const useSpaceRules = (spaceKey: string) =>
  useRuleList(`space-rules:${spaceKey}`, () => listSpaceRules(spaceKey));

export function SpacePanelHost(): React.JSX.Element | null {
  const spaceKey = useSpacePanelStore((state) => state.spaceKey);
  const placeMoved = useSpacePanelPlaceMoved(spaceKey !== null);
  const { shown: shownKey, onExited } = useRetainedPeek(spaceKey);
  useMirror(placeMoved, (stale) => {
    if (stale) closeSpacePanel();
  });
  useAsyncWork(() => (spaceKey === null ? undefined : fetchSpaceDetail(spaceKey)), [spaceKey]);
  const taskPeekOpen = useTaskStore((state) => state.peekId !== null);
  useMirror(taskPeekOpen, (peeking) => {
    if (peeking) closeSpacePanel();
  });
  const name = useStore((s) =>
    shownKey === null ? undefined : s.spaces.recordsById[shownKey]?.name
  );
  if (shownKey === null) return null;
  return (
    <SpacePeek
      spaceKey={shownKey}
      name={name ?? "Space"}
      open={spaceKey !== null && !placeMoved}
      onClose={closeSpacePanel}
      onExited={onExited}
    />
  );
}

function SpacePeek({
  spaceKey,
  name,
  open,
  onClose,
  onExited
}: {
  spaceKey: string;
  name: string;
  open: boolean;
  onClose: () => void;
  onExited: () => void;
}) {
  useSessionPageOnOpen(`space:${spaceKey}`, open);
  const detail = useStore((s) => s.spaces.detailByKey[spaceKey]);
  const failed = useStore(
    (s) => (s.spaces.detailPhaseByKey[spaceKey] ?? "idle") === LOAD_PHASE.error
  );
  const mutable = useStore((s) => selectSpaceWritable(s, spaceKey));
  const requestedTab = useSpacePanelStore((s) => s.requestedTab);
  const [picked, setPicked] = useState<{ key: string; tab: SpacePanelTab } | null>(null);
  const pick = (next: SpacePanelTab) => {
    setPicked({ key: spaceKey, tab: next });
    writeStoredText(tabKey(spaceKey), next);
  };
  useMirror(open ? requestedTab : null, (next) => {
    if (next === null) return;
    setPicked({ key: spaceKey, tab: next });
    writeStoredText(tabKey(spaceKey), next);
    consumeSpacePanelTab();
  });
  const tab =
    (open && requestedTab !== null ? requestedTab : null) ??
    (picked?.key === spaceKey ? picked.tab : storedTab(spaceKey));
  const RulesHead = useMemo(
    () =>
      function RulesHead({ back }: { readonly back: () => void }) {
        return (
          <SurfaceHead
            back={
              <Button iconOnly data-nested-back="" aria-label="Back" title="Back" onClick={back}>
                <ArrowLeft size={ICON.SM} aria-hidden />
              </Button>
            }
            title="Space rules"
            onClose={onClose}
            closeLabel="Close Space panel"
          />
        );
      },
    [onClose]
  );
  return (
    <PeekSurface
      open={open}
      onClose={onClose}
      onExited={onExited}
      focusOnOpen
      ariaLabel={`${detail?.title ?? name} Space`}
      className="space-peek work-ticket absolute"
    >
      <SpaceMutationContext value={mutable}>
        <NestedViews
          kind="peek"
          views={[
            {
              id: "rules",
              title: "Space rules",
              kind: "peek",
              Head: RulesHead,
              render: () => <SpaceRules key={spaceKey} spaceKey={spaceKey} />
            }
          ]}
        >
          {(openView) => (
            <>
              <SurfaceHead
                nav={
                  <SpaceTabs value={tab} onChange={pick} variant="pill" label="Show">
                    <SpaceTabItem value="general">General</SpaceTabItem>
                    <SpaceTabItem value="chats">Chats</SpaceTabItem>
                    <SpaceTabItem value="tasks">Tasks</SpaceTabItem>
                    <SpaceTabItem value="automations">Automations</SpaceTabItem>
                  </SpaceTabs>
                }
                onClose={onClose}
                closeLabel="Close Space panel"
              />
              {detail ? (
                <SpaceTabBody
                  detail={detail}
                  tab={tab}
                  mutable={mutable}
                  onClose={onClose}
                  onOpenRules={() => openView("rules")}
                />
              ) : (
                <SurfaceBody>
                  <SpaceLoadState spaceKey={spaceKey} failed={failed} frame="inline" />
                </SurfaceBody>
              )}
            </>
          )}
        </NestedViews>
      </SpaceMutationContext>
    </PeekSurface>
  );
}

function SpaceTabBody({
  detail,
  tab,
  mutable,
  onClose,
  onOpenRules
}: {
  detail: SpaceDetail;
  tab: SpacePanelTab;
  mutable: boolean;
  onClose: () => void;
  onOpenRules: () => void;
}) {
  if (tab === "chats")
    return <SpaceChatsList detail={detail} mutable={mutable} onClose={onClose} />;
  if (tab === "tasks")
    return <SpaceTasksList detail={detail} mutable={mutable} onClose={onClose} />;
  if (tab === "automations") return <SpaceAutomationsList detail={detail} onClose={onClose} />;
  return (
    <SurfaceBody>
      <SpaceInstructions key={detail.key} spaceKey={detail.key} />
      <SpaceLinks detail={detail} onOpenRules={onOpenRules} />
    </SurfaceBody>
  );
}

function SpaceLinks({ detail, onOpenRules }: { detail: SpaceDetail; onOpenRules: () => void }) {
  const mutable = useSpaceMutable();
  const kind = useStore((s) => selectSpaceKind(s, detail.key));
  const target = useMemo(() => spaceActionTarget(detail, kind), [detail, kind]);
  const memory = useMemo(
    () =>
      spaceActionsOffered({
        space: target,
        reach: "aimed",
        mutable,
        panels: [],
        atSpaceHome: true
      }).find((action) => action.id === "open-memory"),
    [target, mutable]
  );
  const rules = useSpaceRules(detail.key);
  let count: string | number | undefined;
  if (rules.readFailed) count = "Couldn’t read";
  else if (rules.rules !== undefined) count = rules.rules.length || "None";
  const links: Link[] = [];
  if (memory?.kind === "destination")
    links.push({
      key: memory.id,
      icon: <memory.icon size={ICON.SM} aria-hidden />,
      label: memory.label,
      disabled: memory.availability.state === "disabled",
      title: memory.availability.state === "disabled" ? memory.availability.reason : undefined,
      onOpen: () => runSpaceAction(memory.label, () => performSpaceAction(memory, target))
    });
  links.push({
    key: "rules",
    nestedViewId: "rules",
    icon: <ShieldCheck size={ICON.SM} aria-hidden />,
    label: "Rules",
    meta: count,
    onOpen: onOpenRules
  });
  return <Links links={links} />;
}

const ruleRow: RuleRowChassis = ({ icon, title, state, end, onContextMenu }) => (
  <PanelRow lead={icon} label={title} meta={state} end={end} onContextMenu={onContextMenu} />
);

function SpaceRules({ spaceKey }: { spaceKey: string }) {
  const mutable = useSpaceMutable();
  const { mode } = useDefaultApprovalMode();
  const rules = useSpaceRules(spaceKey);
  const all = rules.rules ?? [];
  return (
    <SurfaceBody
      kind="list"
      label="Space rules"
      rows={RULE_DECISIONS.flatMap((decision) => rulesDeciding(all, decision)).map((rule) => (
        <li key={rule.id}>
          <PermissionRuleRow
            rule={rule}
            state={mode === undefined ? undefined : ruleState(rule, mode)}
            busy={rules.busy(rule) || !mutable}
            chassis={ruleRow}
            trigger="value"
            onDecide={(next) => rules.decide(rule, next)}
            onRemove={() => rules.remove(rule)}
            onSaved={rules.saved}
          />
        </li>
      ))}
      end={
        <>
          {rules.readFailed && (
            <li>
              <PanelRow
                quiet
                label="Couldn’t read the rules."
                end={{
                  kind: "text",
                  node: (
                    <Button size="sm" variant="ghost" onClick={() => void rules.refresh()}>
                      Retry
                    </Button>
                  )
                }}
              />
            </li>
          )}
          {rules.failed && (
            <li>
              <PanelRow quiet label="Couldn’t change the rule. Try again." />
            </li>
          )}
          <li>
            <AddRule
              list={{ kind: "space", space_id: spaceKey }}
              rules={all}
              align="start"
              trigger={({ open, expanded, disabled }) => (
                <PanelRow
                  as="button"
                  quiet
                  lead={<Plus size={ICON.SM} aria-hidden />}
                  label="Add rule"
                  aria-haspopup="menu"
                  aria-expanded={expanded}
                  disabled={disabled || !mutable}
                  onClick={open}
                />
              )}
              onSaved={rules.saved}
            />
          </li>
        </>
      }
    />
  );
}

const instructionsText = (instructions: SpaceInstructionsState | undefined): string =>
  instructions?.kind === SPACE_INSTRUCTIONS.manual ||
  instructions?.kind === SPACE_INSTRUCTIONS.generated
    ? instructions.text
    : "";

async function drainQueuedSaves(
  queued: { current: string | undefined },
  spaceKey: string,
  setError: (message: string | null) => void
): Promise<void> {
  while (queued.current !== undefined) {
    const next = queued.current;
    queued.current = undefined;
    if (next === instructionsText(getState().spaces.recordsById[spaceKey]?.instructions).trim())
      continue;
    setError(null);
    try {
      await updateSpaceSettings(spaceKey, {
        expected: { kind: SPACE_EXPECTED.latest },
        changes: [
          {
            kind: SPACE_CHANGE.instructions,
            instructions:
              next === ""
                ? { kind: SPACE_INSTRUCTIONS_INPUT.cleared }
                : { kind: SPACE_INSTRUCTIONS_INPUT.written, text: next }
          }
        ]
      });
    } catch (cause) {
      setError(
        `Couldn’t save the instructions. ${reportActionFailure("save the instructions", cause)}`
      );
    }
  }
}

function SpaceInstructions({ spaceKey }: { spaceKey: string }) {
  const mutable = useSpaceMutable();
  const space = useStore((state) => state.spaces.recordsById[spaceKey]);
  const stored = instructionsText(space?.instructions);
  const generated = space?.instructions.kind === SPACE_INSTRUCTIONS.generated;
  const [draft, setDraft] = useState(stored);
  const [seen, setSeen] = useState(stored);
  const mutation = useMutationState<"save" | "write">();
  const { busy, error, fail } = mutation;
  const writing = mutation.isBusy("write");
  const saving = useRef(false);
  const queuedSave = useRef<string | undefined>(undefined);

  if (seen !== stored) {
    setSeen(stored);
    if (draft === seen) setDraft(stored);
  }
  if (!space) return null;

  const save = async () => {
    if (!mutable || writing) return;
    queuedSave.current = draft.trim();
    if (saving.current) return;
    saving.current = true;
    await mutation
      .runAs("save", () => drainQueuedSaves(queuedSave, spaceKey, fail))
      .finally(() => {
        saving.current = false;
      });
  };
  const write = async () => {
    if (!mutable || busy) return;
    await mutation.runAs(
      "write",
      async () => {
        await generateSpaceInstructions(spaceKey);
      },
      (cause) =>
        `Couldn’t write the instructions. ${reportActionFailure("write the instructions", cause)}`
    );
  };

  const offered = generated || !stored.trim();
  const draftedNote =
    generated && stored.trim()
      ? "Arden drafted these from your Memory. Adjust anything it missed."
      : undefined;
  const note = error || (writing ? "Writing from this Space’s Memory…" : draftedNote);

  return (
    <Card kind="hang" label="This Space’s instructions">
      <NoteTextarea
        value={draft}
        rows={1}
        spellCheck={false}
        readOnly={!mutable}
        disabled={writing}
        aria-label="Space instructions"
        placeholder="What is this Space for?"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => void save()}
      />
      {(note !== undefined || (offered && mutable)) && (
        <CardFoot
          end={
            offered &&
            mutable && (
              <Button
                size="sm"
                variant="ghost"
                disabled={!mutable || busy}
                onClick={() => void write()}
              >
                {stored.trim() ? "Rewrite" : "Draft instructions"}
              </Button>
            )
          }
        >
          <small className="min-w-0 text-fixed-metadata leading-[var(--leading-metadata)] text-muted">
            {note !== undefined && (
              <BlurSwap swapKey={note} className="max-w-full">
                {note}
              </BlurSwap>
            )}
          </small>
        </CardFoot>
      )}
    </Card>
  );
}

const sessionName = (row: { readonly name: SessionName } | undefined): string | null =>
  row === undefined ? null : nameText(row.name);

function SpaceChatsList({
  detail,
  mutable,
  onClose
}: {
  detail: SpaceDetail;
  mutable: boolean;
  onClose: () => void;
}) {
  const workingIds = useStore(selectWorkingChatIds);
  const unreadIds = useStore(selectUnreadSessionIds);
  const sessionRows = useStore((state) => state.sessions);
  const recordsById = useStore((state) => state.spaces.recordsById);
  const recordOrder = useStore((state) => state.spaces.recordOrder);
  const menuSpaces = useMemo(
    () => recordOrder.flatMap((id) => (recordsById[id] ? [recordsById[id]] : [])),
    [recordOrder, recordsById]
  );
  const sessionMenu = useSessionMenu(sessionRows, menuSpaces, { mutable });
  const pageKey = `space:${detail.key}` as const;
  const page = useSessionPage(pageKey, 0);
  const row = (sessionId: string) => sessionRows.find((entry) => entry.session_id === sessionId);
  const rows = useMemo(() => spaceListedChats(sessionRows, detail.key), [detail.key, sessionRows]);
  const open = (sessionId: string) => {
    onClose();
    void navigateToSession(sessionId);
  };
  const menuAt = (sessionId: string, position: ContextMenuPosition) =>
    sessionMenu.openMenu(sessionId, position);
  const failure = page.status.kind === LOAD_PHASE.error && (
    <InlineError onRetry={() => void sessionPages.load(pageKey, "refresh")}>
      Couldn’t refresh chats.
    </InlineError>
  );
  return (
    <>
      <SurfaceBody
        kind="list"
        label="Chats"
        notice={failure}
        rows={(page.loaded ? rows : []).map((chat) => {
          const id = chat.session_id;
          const lead = (
            <MessageSquare
              size={ICON.XS}
              aria-hidden
              className={workingIds.has(id) ? "text-ink" : "text-muted"}
            />
          );
          return (
            <li key={id}>
              {sessionMenu.renamingId === id ? (
                <PanelRow editing lead={lead}>
                  <SessionRenameField
                    sessionId={id}
                    name={sessionName(row(id))}
                    onDone={() => sessionMenu.setRenamingId(null)}
                  />
                </PanelRow>
              ) : (
                <SpaceChatItem
                  id={id}
                  sessionRef={row(id)?.public_ref ?? id}
                  name={chatName(chat)}
                  lead={lead}
                  unread={unreadIds.has(id)}
                  onOpen={() => open(id)}
                  onMenu={menuAt}
                />
              )}
            </li>
          );
        })}
        end={
          page.loaded &&
          mutable && (
            <li>
              <PanelRow
                as="button"
                quiet
                lead={<Plus size={ICON.SM} aria-hidden />}
                label="New chat"
                onClick={() => {
                  onClose();
                  void navigateNewChat(detail.key);
                }}
              />
            </li>
          )
        }
      />
      {sessionMenu.menu}
    </>
  );
}

function SpaceChatItem({
  id,
  sessionRef,
  name,
  lead,
  unread,
  onOpen,
  onMenu
}: {
  readonly id: string;
  readonly sessionRef: string;
  readonly name: string;
  readonly lead: ReactNode;
  readonly unread: boolean;
  readonly onOpen: () => void;
  readonly onMenu: (sessionId: string, position: ContextMenuPosition) => void;
}) {
  const preview = usePreview({ kind: "session", ref: sessionRef }, { label: name, side: "inline" });
  const menuTriggers = rowMenuTriggers((at) => onMenu(id, at));
  return (
    <>
      <PanelRow
        as="button"
        lead={lead}
        label={
          <>
            {unread && <span className="sr-only">Unread: </span>}
            {name}
          </>
        }
        end={unread ? { kind: "value", node: railDot("unread").mark } : undefined}
        bind={preview.triggerProps}
        onPointerEnter={() => schedulePrefetchSession(id)}
        onPointerLeave={() => cancelScheduledPrefetch(id)}
        onPointerDown={(event) => {
          if ("onPointerDown" in preview.triggerProps) preview.triggerProps.onPointerDown();
          if (event.button === 0) prefetchSession(id);
        }}
        onClick={onOpen}
        onContextMenu={menuTriggers.onContextMenu}
        onKeyDown={menuTriggers.onKeyDown}
      />
      {preview.card}
    </>
  );
}

type SpaceTaskRun = SpaceWorkPage["runs"][number];

function runsByItem(runs: readonly SpaceTaskRun[]): ReadonlyMap<string, SpaceTaskRun> {
  const byItem = new Map<string, SpaceTaskRun>();
  for (const run of runs) if (!byItem.has(run.item_id)) byItem.set(run.item_id, run);
  return byItem;
}

function spaceTaskHandlers(item: SpaceTask, onClose: () => void): TaskMenuHandlers {
  return {
    change: (patch) =>
      void changeTask(item, patch).catch((cause: unknown) =>
        showNotice(
          {
            title: "Couldn’t update the Task",
            detail: reportActionFailure("update Task from Space", cause, {
              context: { id: item.item_id }
            }),
            status: { word: "failed", tone: "danger" }
          },
          `space-task:${item.item_id}`
        )
      ),
    stop: () =>
      void stopTask(item).then(() => {
        const detail = stopFailure(useTaskStore.getState().stops.get(item.item_id));
        if (detail !== null) {
          showNotice(
            {
              title: "Couldn’t stop the Task",
              detail,
              status: { word: "failed", tone: "danger" }
            },
            `space-task-stop:${item.item_id}`
          );
        }
      }),
    openSource: () => {
      const origin = item.sources.find((source) => source.kind === "chat");
      if (!origin) return;
      void navigateToTaskSource(origin)
        .then((navigation) => {
          if (navigation.ok) onClose();
          else
            showNotice(
              {
                title: "Couldn’t open the source chat",
                detail: navigation.error,
                status: { word: "failed", tone: "danger" }
              },
              `space-task-source:${item.item_id}`
            );
        })
        .catch((cause: unknown) =>
          showNotice(
            {
              title: "Couldn’t open the source chat",
              detail: reportActionFailure("open Task source from Space", cause, {
                context: { id: item.item_id }
              }),
              status: { word: "failed", tone: "danger" }
            },
            `space-task-source:${item.item_id}`
          )
        );
    }
  };
}

const SPACE_TASK_PANEL_CLASS =
  "layout-card [--panel-fill-inset:0px] [--list-row-height:var(--control-size-lg)] [--list-row-pad-block:var(--space-1)] [--row-inset:0px] [--row-edge:0px] [--row-hang-edge:0px] [--row-content-inset:var(--card-inset)]";

function SpaceTaskListRows({
  label,
  items,
  runs,
  mutable,
  onClose
}: {
  readonly label: string;
  readonly items: readonly SpaceTask[];
  readonly runs: ReadonlyMap<string, SpaceTaskRun>;
  readonly mutable: boolean;
  readonly onClose: () => void;
}) {
  return (
    <div className={SPACE_TASK_PANEL_CLASS}>
      <PanelRows
        full
        label={label}
        rows={items.map((item) => (
          <li key={item.item_id}>
            <SpaceTaskRow
              item={item}
              run={runs.get(item.item_id)}
              mutable={mutable}
              onClose={onClose}
              onOpen={() => {
                onClose();
                openTaskPeek(item.item_id, item);
              }}
            />
          </li>
        ))}
      />
    </div>
  );
}

function SpaceTasksList({
  detail,
  mutable,
  onClose
}: {
  detail: SpaceDetail;
  mutable: boolean;
  onClose: () => void;
}) {
  const { page } = useTaskPage({ spaceId: detail.key });
  const runs = useMemo(() => runsByItem(page?.runs ?? []), [page]);
  const { active, waiting, finished } = useMemo(() => {
    const items = (page?.items ?? detail.work.work_items).toSorted(byState);
    const activeItems: SpaceTask[] = [];
    const waitingItems: SpaceTask[] = [];
    const finishedItems: SpaceTask[] = [];
    for (const item of items) {
      const group = taskListGroup(stateOf(item));
      if (group === "active") activeItems.push(item);
      else if (group === "waiting") waitingItems.push(item);
      else finishedItems.push(item);
    }
    return { active: activeItems, waiting: waitingItems, finished: finishedItems };
  }, [page, detail.work.work_items]);
  const hasAny = active.length > 0 || waiting.length > 0 || finished.length > 0;
  return (
    <SurfaceBody kind="peek">
      <SectionGroup>
        {!hasAny && <EmptyLine>No Tasks in this Space</EmptyLine>}
        {active.length > 0 && (
          <Section label="Active" meta={String(active.length)}>
            <SpaceTaskListRows
              label="Active tasks"
              items={active}
              runs={runs}
              mutable={mutable}
              onClose={onClose}
            />
          </Section>
        )}
        {waiting.length > 0 && (
          <Section label="Waiting" meta={String(waiting.length)}>
            <SpaceTaskListRows
              label="Waiting tasks"
              items={waiting}
              runs={runs}
              mutable={mutable}
              onClose={onClose}
            />
          </Section>
        )}
        {finished.length > 0 && (
          <Disclosure label={`${finished.length} finished`} lazy>
            <SpaceTaskListRows
              label="Finished tasks"
              items={finished}
              runs={runs}
              mutable={mutable}
              onClose={onClose}
            />
          </Disclosure>
        )}
        {mutable && (
          <div className={SPACE_TASK_PANEL_CLASS}>
            <PanelRows
              full
              rows={
                <li>
                  <PanelRow
                    as="button"
                    quiet
                    lead={<Plus size={ICON.SM} aria-hidden />}
                    label="Add a Task"
                    onClick={() => {
                      onClose();
                      putInComposer(useStore.getState().currentSessionId, "Start a Task to ", {
                        answer: false
                      });
                    }}
                  />
                </li>
              }
            />
          </div>
        )}
      </SectionGroup>
    </SurfaceBody>
  );
}

function SpaceTaskRow({
  item,
  run,
  mutable,
  onClose,
  onOpen
}: {
  readonly item: SpaceTask;
  readonly run: SpaceTaskRun | undefined;
  readonly mutable: boolean;
  readonly onClose: () => void;
  readonly onOpen: () => void;
}) {
  const state = stateOf(item);
  const running = state === "working" || run?.run.kind === TASK_RUN.running;
  const activeChatRunId =
    state === "working" &&
    run?.run.kind === TASK_RUN.running &&
    run.run.chat_run.kind === RUN_REF.run
      ? run.run.chat_run.run_id
      : null;
  const live = useSessionLiveStatus({
    sessionId: state === "working" ? (run?.session_id ?? null) : null,
    runId: activeChatRunId,
    observeProgress: false
  });
  const menu = useRowMenu();
  const preview = usePreview(
    { kind: "task", task: { item_id: item.item_id } },
    { label: item.text, side: "inline" }
  );
  const wakeAt = item.next_attempt.kind === TASK_NEXT_ATTEMPT.at ? item.next_attempt.at : null;
  let detail: string | undefined;
  if (state === "working") detail = live.line ?? undefined;
  else if (state === "waiting" && wakeAt !== null) {
    const formatted = formatRelativeFromNow(wakeAt);
    if (formatted !== "") detail = `Next check ${formatted}`;
  }
  let meta: ReactNode = false;
  if (state === "needs_you") {
    meta = (
      <StatusMark kind="word" tone="warn">
        {STATE_LABEL[state]}
      </StatusMark>
    );
  } else if (state === "stopped") {
    meta = (
      <StatusMark kind="word" tone="bad">
        {STATE_LABEL[state]}
      </StatusMark>
    );
  } else if (state !== "open" && state !== "done" && state !== "cancelled") {
    meta = STATE_LABEL[state];
  }
  return (
    <>
      <PanelRow
        as="button"
        lead={<TaskStateGlyph state={state} />}
        label={item.text}
        detail={detail}
        meta={meta}
        bind={preview.triggerProps}
        onClick={onOpen}
        onContextMenu={menu.triggers.onContextMenu}
        onKeyDown={menu.triggers.onKeyDown}
      />
      {preview.card}
      <ContextMenu
        state={menu.position}
        onClose={menu.close}
        ariaLabel={`${item.text} actions`}
        entries={
          menu.position
            ? taskMenuEntries({
                item,
                state,
                running,
                surface: "elsewhere",
                mutable,
                handlers: spaceTaskHandlers(item, onClose)
              })
            : []
        }
      />
    </>
  );
}

function SpaceAutomationsList({ detail, onClose }: { detail: SpaceDetail; onClose: () => void }) {
  const automations = useAutomations();
  const sessions = useStore((state) => state.sessions);
  const rows = useMemo(() => {
    const inSpace = new Set([
      ...(detail.conversation.kind === SPACE_CONVERSATION.opened
        ? [detail.conversation.session_id]
        : []),
      ...sessions.filter((row) => spaceIdOf(row.space) === detail.key).map((row) => row.session_id)
    ]);
    return (automations ?? []).filter(
      (automation) =>
        (automation.chat.kind === AUTOMATION_CHAT_CHOICE.own ||
          automation.chat.kind === AUTOMATION_CHAT_CHOICE.yours) &&
        inSpace.has(automation.chat.session_id)
    );
  }, [automations, sessions, detail]);
  return (
    <SurfaceBody
      kind="list"
      label="Automations"
      rows={rows.map((automation) => (
        <li key={automation.task_id}>
          <PanelRow
            as="button"
            lead={<Zap size={ICON.XS} aria-hidden className="text-muted" />}
            label={automation.name.trim() || "Untitled"}
            detail={<InlineMarkup text={outcomeLabel(automation)} />}
            onClick={() => {
              onClose();
              void navigateToAutomations(automation.task_id);
            }}
          />
        </li>
      ))}
      end={
        rows.length === 0 && (
          <li>
            <EmptyLine>No automations in this Space</EmptyLine>
          </li>
        )
      }
    />
  );
}
