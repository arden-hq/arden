import { useMemo, useState } from "react";
import { useMirror } from "@/lib/react/useMirror";
import { useSubscription } from "@/lib/react/useSubscription";
import { AnimatePresence } from "motion/react";
import { useMutationState } from "@/hooks/useMutationState";
import {
  groupLabel,
  systemNote,
  ledgerKeyOf,
  stopTargetOf,
  runButtonLabel
} from "@/features/automations/components/automationDetailModel";
import { HOLD } from "@/lib/motion/tokens";
import { automationMenuEntries } from "@/actions/automationMenu";
import { useStore } from "@/stores";
import type { Automation, AutomationRun } from "@/api/types";
import { automationPermissionChat } from "@arden-hq/protocol/automations";
import type { ChatApprovalMode } from "@arden-hq/protocol/chat";
import { runSummary } from "@/features/automations/lib/runSummary";
import { TEMPLATES } from "@/features/automations/lib/templates";
import {
  automationName,
  followsChatModel,
  formFromPreset
} from "@/features/automations/lib/schedule";
import {
  isRuntimeTriggerType,
  runtimeTriggersOnly,
  triggerSummary
} from "@/domain/automation/triggerSchedule";
import {
  useAutomationForm,
  type DetailSeed,
  DETAIL_SEED_KIND
} from "@/features/automations/hooks/useAutomationForm";
import { useAutomationLedger } from "@/features/automations/hooks/useAutomationLedger";
import { useAutomationPermission } from "@/features/automations/hooks/useAutomationPermission";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { TabPanels } from "@/components/ui/TabPanels";
import { AutomationRunSetup } from "./AutomationRunSetup";
import { automationTimingStatus } from "@/features/automations/components/automationTiming";
import { AutomationDeleteDialog } from "./AutomationDeleteDialog";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { useTimeout } from "@/lib/react/useTimeout";
import { AutomationActivityLedger } from "./AutomationActivityLedger";
import { AutomationInstructions } from "./AutomationInstructions";
import { useAutomationPlanHold } from "@/features/automations/components/useAutomationPlanHold";
import { Card, Section, SurfaceBody, SurfaceHead, SurfacePage } from "@/components/layout/Layout";
import { EditableTitle } from "@/components/layout/EditableTitle";
import { AutomationDetailActions } from "@/features/automations/components/AutomationDetailActions";
import { AutomationApprovalCallout } from "@/features/automations/components/AutomationApprovalCallout";
import {
  AutomationDraftFoot,
  AutomationTemplates
} from "@/features/automations/components/AutomationDraftExtras";
import { useAutomationRunMenus } from "@/features/automations/hooks/useAutomationRunMenus";
import {
  useAutomationActions,
  type BusyAction,
  BUSY_ACTION
} from "@/features/automations/hooks/useAutomationActions";
import {
  AUTOMATION_CHAT_CHOICE_KIND,
  AUTOMATION_RUN_STATUS
} from "@/lib/protocolValues/automations";
import { UNTITLED_AUTOMATION_NAME } from "@/domain/automation/automationName";
import { LOAD_PHASE } from "@/lib/data/loadView";

export function AutomationDetail({
  mutable = true,
  seed,
  onClose,
  onCreated,
  onDiscardDraft,
  onDeleted,
  onDirtyChange,
  onOpenRun,
  onOpenRunChannel,
  onOpenTrigger,
  onRunsRead,
  onOpenChannel,
  onDuplicate,
  openLatestRun = false,
  onLatestRunConsumed
}: {
  mutable?: boolean | undefined;
  seed: DetailSeed;
  onClose: () => void;
  onCreated: (automation: Automation) => void;
  onDiscardDraft: () => void;
  onDeleted?: (() => void) | undefined;
  onDirtyChange?: ((dirty: boolean) => void) | undefined;
  onOpenRun?: ((run: AutomationRun, runTitle: string) => void) | undefined;
  onOpenRunChannel?: ((sessionId: string) => void) | undefined;
  onOpenTrigger?: (() => void) | undefined;
  onRunsRead?: ((runs: AutomationRun[] | null) => void) | undefined;
  onOpenChannel?: ((sessionId: string) => void) | undefined;
  onDuplicate?: (() => void) | undefined;
  openLatestRun?: boolean | undefined;
  onLatestRunConsumed?: (() => void) | undefined;
}): React.JSX.Element {
  const automation = seed.kind === DETAIL_SEED_KIND.existing ? seed.automation : null;
  const foldKey = automation?.task_id ?? "new";
  const builtin = Boolean(automation?.builtin);
  const system = automation?.system ?? null;
  const openRunChat = system === null ? onOpenRunChannel : undefined;
  const sessions = useStore((state) => state.sessions);
  const spaceRecords = useStore((state) => state.spaces.recordsById);
  const awaitingConnection = useMemo(
    () =>
      new Set(
        sessions
          .filter((session) => (session.pending_connections_count ?? 0) > 0)
          .map((session) => session.session_id)
      ),
    [sessions]
  );
  const summarize = (run: AutomationRun): string =>
    runSummary(run, run.chat_session_id !== null && awaitingConnection.has(run.chat_session_id));

  const {
    form,
    dirty,
    descriptionState,
    update: updateFormFields,
    replace: replaceForm,
    markSaved,
    revert
  } = useAutomationForm(seed, mutable);
  const [draftMode, setDraftMode] = useState<ChatApprovalMode>("ask");
  const actions = useMutationState<BusyAction>();
  const { fail: setMutationError, reset: clearMutationError } = actions;
  const busy = actions.busyKey;
  const mutationError = actions.error;
  const saves = useMutationState();
  const saving = saves.busy;
  const [moreMenu, setMoreMenu] = useState<MenuAt | null>(null);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const taskId = automation?.task_id ?? null;
  const pendingApprovals = automation?.pending_approvals;
  const running = automation?.running_since != null;
  const waiting = automation?.waiting_on != null;
  const scheduleSupported = runtimeTriggersOnly(form.schedule);
  const valid = form.prompt.trim().length > 0 && scheduleSupported;
  const unsaved = dirty && !saving;
  const templates = TEMPLATES.filter((template) =>
    template.payload.triggers.every((trigger) => isRuntimeTriggerType(trigger.type))
  );
  const spaceNames = useMemo(
    () =>
      Object.fromEntries(Object.values(spaceRecords).map((space) => [space.space_id, space.name])),
    [spaceRecords]
  );
  const channel = automation
    ? (sessions.find((session) => session.origin_automation_id === automation.task_id) ?? null)
    : null;
  const setup = form.setup;
  const yourChatId =
    setup?.chat.kind === AUTOMATION_CHAT_CHOICE_KIND.yours ? setup.chat.session_id : null;
  const sharedChat = followsChatModel(setup);
  const draftPermissionChatId = sharedChat ? yourChatId : null;
  const permissionChatId = automation
    ? automationPermissionChat(automation)
    : draftPermissionChatId;
  const {
    permission,
    saving: permissionSaving,
    changeMode
  } = useAutomationPermission(permissionChatId, setMutationError);
  const {
    runs,
    runsError,
    ledger,
    hiddenActivity,
    showAll: showAllActivity,
    retry: retryLedger
  } = useAutomationLedger(
    taskId,
    automation?.last_run_at ?? null,
    automation?.running_since ?? null
  );
  const ledgerKey = ledgerKeyOf({ runs, runsError, ledger });
  useMirror(runs, (read) => onRunsRead?.(read), { restartOn: [onRunsRead] });
  const [runCompleted, setRunCompleted] = useState(false);
  const runningChanged = useDepsChanged([running]);
  if (runningChanged) setRunCompleted(!running);
  useTimeout(() => setRunCompleted(false), runCompleted ? HOLD.acknowledge * 1000 : null, {
    restartOn: [running]
  });

  const liveRun = runs?.find((row) => row.status === AUTOMATION_RUN_STATUS.running) ?? null;
  const stopTarget = stopTargetOf(liveRun, automation?.chat?.session_id);
  const [stopSent, setStopSent] = useState(false);
  if (runningChanged && !running) setStopSent(false);
  const canStop = running && !waiting && mutable && stopTarget !== null;
  const toggleLabel = automation?.enabled ? "Pause" : "Resume";
  const pauseLabel = busy === BUSY_ACTION.toggle ? "Updating" : toggleLabel;
  const activeState = running || busy === BUSY_ACTION.run ? "running" : "idle";
  const runVisualState = runCompleted ? "completed" : activeState;
  const stopping = stopSent || busy === BUSY_ACTION.stop;
  const runLabel = runButtonLabel({
    state: runVisualState,
    waitingOn: automation?.waiting_on ?? null,
    canStop,
    stopping
  });

  useMirror(unsaved, (dirty) => onDirtyChange?.(dirty), { restartOn: [onDirtyChange] });
  useSubscription(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const { persist, create, toggle, run, stop, reset, remove } = useAutomationActions({
    mutable,
    existing: seed.kind === DETAIL_SEED_KIND.existing,
    automation,
    taskId,
    form,
    valid,
    setup,
    sharedChat,
    draftMode,
    unsaved,
    running,
    canStop,
    stopSent,
    stopTarget,
    busy,
    actions,
    saves,
    updateFormFields,
    markSaved,
    revert,
    onDirtyChange,
    onCreated,
    onDeleted,
    setStopSent,
    setDeleteConfirmOpen
  });
  const updateForm: typeof updateFormFields = (patch) => {
    clearMutationError();
    updateFormFields(patch);
  };

  const {
    runContextMenu,
    closeRunContextMenu,
    runContextEntries,
    openRunContextMenu,
    openRunDestination
  } = useAutomationRunMenus({
    runs,
    sessions,
    mutable,
    onOpenRun,
    openRunChat,
    openLatestRun,
    onLatestRunConsumed,
    setMutationError
  });
  const moreEntries = automation
    ? automationMenuEntries({
        automation,
        channelSessionId: channel && onOpenChannel ? channel.session_id : null,
        mutable: mutable && !busy,
        stoppable: canStop && !stopSent,
        runBlocked: !automation.enabled || running || runCompleted || unsaved,
        handlers: {
          openChannel: (sessionId) => onOpenChannel?.(sessionId),
          runNow: () => void run(),
          stop: () => void stop(),
          duplicate: () => onDuplicate?.(),
          toggle: () => void toggle(),
          delete: () => setDeleteConfirmOpen(true)
        },
        local: [{ id: "close", label: "Close automations", run: onClose }]
      })
    : [];

  const pendingDescription =
    descriptionState === LOAD_PHASE.loading
      ? "Writing a short description…"
      : "Description unavailable.";
  const summaryText =
    form.description?.trim() ||
    (seed.kind === DETAIL_SEED_KIND.draft
      ? "Choose instructions and a trigger."
      : pendingDescription);
  const trigger = triggerSummary(form.schedule, automation?.next_run_at);
  const planHold = useAutomationPlanHold(automation?.task_id ?? null);
  const timing = automation ? automationTimingStatus(automation, trigger, planHold) : null;

  return (
    <SurfacePage kind="editor" labelledBy="automation-detail-title">
      <SurfaceHead
        back={<div className="automation-detail__crumb">{groupLabel(automation)}</div>}
        title={
          <EditableTitle
            id="automation-detail-title"
            label="Automation name"
            value={form.name}
            placeholder={UNTITLED_AUTOMATION_NAME}
            onChange={(name) => updateForm({ name })}
            onCommit={() => {
              if (seed.kind === DETAIL_SEED_KIND.existing && dirty && !saving) void persist({});
            }}
            readOnly={builtin}
            autoFocus={seed.kind === DETAIL_SEED_KIND.draft && !seed.preset}
          />
        }
        actions={
          seed.kind === DETAIL_SEED_KIND.existing ? (
            <AutomationDetailActions
              automation={automation}
              busy={Boolean(busy)}
              moreOpen={moreMenu !== null}
              onMore={(event) => setMoreMenu(moreMenu ? null : menuUnder(event, "end"))}
              pauseLabel={pauseLabel}
              pauseDisabled={!mutable || Boolean(busy) || unsaved}
              onToggle={() => void toggle()}
              showRun={automation?.manual_run === true || canStop}
              runPrimary={!unsaved}
              runDisabled={
                canStop
                  ? stopSent || Boolean(busy)
                  : !mutable ||
                    !automation?.enabled ||
                    running ||
                    runCompleted ||
                    unsaved ||
                    Boolean(busy)
              }
              stopGlyph={canStop && !stopSent && busy !== BUSY_ACTION.stop}
              runVisualState={runVisualState}
              runLabel={runLabel}
              onRunOrStop={() => void (canStop ? stop() : run())}
            />
          ) : undefined
        }
      />

      <SurfaceBody>
        <div className="automation-detail__intro">
          <BlurSwap variant="block" swapKey={summaryText}>
            <p className="automation-detail__summary">{summaryText}</p>
          </BlurSwap>
          {timing !== null && (
            <p id="automation-timing-status" className="automation-detail__next-run">
              <BlurSwap swapKey={timing}>{timing}</BlurSwap>
            </p>
          )}
        </div>
        {pendingApprovals && <AutomationApprovalCallout pending={pendingApprovals} />}
        {(system === null || system.settable.includes("prompt")) && (
          <AutomationInstructions
            key={`${foldKey}:instructions`}
            prompt={form.prompt}
            automationName={automationName(form.name, form.prompt)}
            editable={mutable}
            onSave={(prompt) => persist({ prompt })}
            {...(system?.changed.includes("prompt") === true && mutable && !busy && !unsaved
              ? { onReset: () => void reset("prompt") }
              : {})}
          />
        )}
        {system !== null && (
          <p className="automation-detail__read-only-note">{systemNote(system)}</p>
        )}
        {seed.kind === DETAIL_SEED_KIND.draft && !form.prompt.trim() && (
          <AutomationTemplates
            templates={templates}
            onPick={(template) => {
              clearMutationError();
              replaceForm(formFromPreset(template.payload));
            }}
          />
        )}
        <Section key={`${foldKey}:setup`} label="Run setup" fold>
          <Card kind="rows">
            <AutomationRunSetup
              automation={automation}
              form={form}
              mutable={mutable}
              locked={Boolean(busy) || unsaved}
              sessions={sessions}
              spaceNames={spaceNames}
              permission={permission}
              permissionSaving={permissionSaving}
              draftMode={draftMode}
              onDraftMode={setDraftMode}
              onChangeMode={(next) => void changeMode(next)}
              onSave={(patch) => void persist(patch)}
              onReset={(setting) => void reset(setting)}
              onOpenChannel={onOpenChannel}
              onOpenTriggers={onOpenTrigger}
            />
          </Card>
        </Section>

        {automation && (
          <Section
            key={`${foldKey}:activity`}
            label="Activity"
            fold
            end={
              hiddenActivity > 0
                ? {
                    kind: "value",
                    node: (
                      <Button size="sm" onClick={showAllActivity}>
                        Show all
                      </Button>
                    )
                  }
                : undefined
            }
          >
            <Card kind="rows">
              <TabPanels value={ledgerKey} direction={-1} axis="y">
                <AutomationActivityLedger
                  runs={runs}
                  runsError={runsError}
                  ledger={ledger}
                  onRetry={retryLedger}
                  summarize={summarize}
                  onOpenRun={openRunDestination}
                  canOpenRunMenu={(run) =>
                    Boolean(onOpenRun || (run.chat_session_id && openRunChat))
                  }
                  onOpenRunMenu={openRunContextMenu}
                />
              </TabPanels>
            </Card>
          </Section>
        )}

        <AnimatePresence initial={false}>
          {mutationError && (
            <Callout key="mutation-error" tone="bad" title="Couldn’t update automation">
              {mutationError}
            </Callout>
          )}
        </AnimatePresence>
      </SurfaceBody>

      {seed.kind === DETAIL_SEED_KIND.draft && (
        <AutomationDraftFoot
          creating={busy === BUSY_ACTION.create}
          canCreate={mutable && valid}
          onDiscard={onDiscardDraft}
          onCreate={() => void create()}
        />
      )}
      <ContextMenu
        state={runContextMenu}
        onClose={closeRunContextMenu}
        entries={runContextEntries}
        ariaLabel="Run actions"
      />

      <ContextMenu
        state={moreMenu}
        onClose={() => setMoreMenu(null)}
        entries={moreEntries}
        ariaLabel="More automation actions"
      />

      <AutomationDeleteDialog
        open={deleteConfirmOpen}
        deleting={busy === BUSY_ACTION.delete}
        mutable={mutable}
        onCancel={() => setDeleteConfirmOpen(false)}
        onConfirm={() => void remove()}
      />
    </SurfacePage>
  );
}
