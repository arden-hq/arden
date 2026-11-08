import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence } from "motion/react";
import { useMutationState } from "@/hooks/useMutationState";
import { MoreHorizontal } from "@/components/icons";
import type { MenuEntry } from "@/lib/menu/model";
import { RunButtonGlyph } from "./AutomationDetailParts";

import {
  groupLabel,
  runMenuEntries,
  systemNote,
  ledgerKeyOf,
  stopTargetOf,
  runButtonLabel
} from "@/features/automations/components/automationDetailModel";
import { ICON } from "@/lib/theme/icons";
import { HOLD } from "@/lib/motion/tokens";
import {
  createAutomation,
  deleteAutomation,
  fetchAutomations,
  resetAutomationSetting,
  runAutomation,
  toggleAutomation,
  updateAutomation
} from "@/actions/automations";
import { automationMenuEntries } from "@/actions/automationMenu";
import { useStore } from "@/stores";
import type { Automation, AutomationRun } from "@/api/types";
import {
  automationPermissionChat,
  type SystemAutomationSetting
} from "@arden-hq/protocol/automations";
import type { ChatApprovalMode } from "@arden-hq/protocol/chat";
import { cancelRun } from "@/api/chat";
import { runSummary } from "@/features/automations/lib/runSummary";
import { TEMPLATES } from "@/features/automations/lib/templates";
import {
  automationName,
  buildCreatePayload,
  buildPayload,
  followsChatModel,
  formFromPreset,
  type FormState
} from "@/features/automations/lib/schedule";
import {
  isRuntimeTriggerType,
  runtimeTriggersOnly,
  triggerSummary
} from "@/domain/automation/triggerSchedule";
import { useAutomationForm, type DetailSeed } from "@/features/automations/hooks/useAutomationForm";
import { useAutomationLedger } from "@/features/automations/hooks/useAutomationLedger";
import { useAutomationPermission } from "@/features/automations/hooks/useAutomationPermission";
import { ContextMenu, type ContextMenuPosition } from "@/components/ui/ContextMenu";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { DynamicIconSwap } from "@/components/ui/IconSwap";
import { TabPanels } from "@/components/ui/TabPanels";
import { AutomationRunSetup } from "./AutomationRunSetup";
import { automationTimingStatus } from "@/features/automations/components/automationTiming";
import { AutomationDeleteDialog } from "./AutomationDeleteDialog";
import { AskAutomationMenu } from "./AskAutomationMenu";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { AutomationActivityLedger } from "./AutomationActivityLedger";
import { runStampParts } from "@/features/automations/components/runStampParts";
import { AutomationInstructions } from "./AutomationInstructions";
import { useAutomationPlanHold } from "@/features/automations/components/useAutomationPlanHold";
import { reportActionFailure } from "@/lib/format/actionFailure";
import {
  Card,
  Section,
  SurfaceBody,
  SurfaceFoot,
  SurfaceHead,
  SurfacePage
} from "@/components/layout/Layout";
import { EditableTitle } from "@/components/layout/EditableTitle";
import { openRunApprovalAt } from "@/actions/run-approvals";
import { showNotice } from "@/lib/toast/toast";

type BusyAction = "create" | "delete" | "reset" | "run" | "stop" | "toggle";

interface RunContextMenuState extends ContextMenuPosition {
  run: AutomationRun;
  runTitle: string;
}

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
}) {
  const automation = seed.kind === "existing" ? seed.automation : null;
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
  const saveSeq = useRef(0);
  const [moreMenu, setMoreMenu] = useState<MenuAt | null>(null);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [runContextMenu, setRunContextMenu] = useState<RunContextMenuState | null>(null);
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
  const yourChatId = setup?.chat.kind === "yours" ? setup.chat.session_id : null;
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
  useEffect(() => onRunsRead?.(runs), [onRunsRead, runs]);
  const wasRunning = useRef(running);
  const [runCompleted, setRunCompleted] = useState(false);

  useEffect(() => {
    let timer: number | undefined;
    if (running) {
      // oxlint-disable-next-line react-hooks-js/set-state-in-effect -- the completion flash reads the wasRunning ref in the same step
      setRunCompleted(false);
    } else if (wasRunning.current) {
      setRunCompleted(true);
      timer = window.setTimeout(() => setRunCompleted(false), HOLD.acknowledge * 1000);
    }
    wasRunning.current = running;
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [running]);

  const liveRun = runs?.find((row) => row.status === "running") ?? null;
  const stopTarget = stopTargetOf(liveRun, automation?.chat?.session_id);
  const [stopSent, setStopSent] = useState(false);
  const runningChanged = useDepsChanged([running]);
  if (runningChanged && !running) setStopSent(false);
  const canStop = running && !waiting && mutable && stopTarget !== null;
  const toggleLabel = automation?.enabled ? "Pause" : "Resume";
  const pauseLabel = busy === "toggle" ? "Updating" : toggleLabel;
  const activeState = running || busy === "run" ? "running" : "idle";
  const runVisualState = runCompleted ? "completed" : activeState;
  const stopping = stopSent || busy === "stop";
  const runLabel = runButtonLabel({
    state: runVisualState,
    waitingOn: automation?.waiting_on ?? null,
    canStop,
    stopping
  });

  useEffect(() => {
    onDirtyChange?.(unsaved);
  }, [unsaved, onDirtyChange]);

  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const persist = async (patch: Partial<FormState>): Promise<boolean> => {
    clearMutationError();
    const next = { ...form, ...patch };
    updateFormFields(patch);
    if (!mutable || !taskId || seed.kind !== "existing") return true;
    const seq = ++saveSeq.current;
    if (next.prompt.trim().length === 0 || !runtimeTriggersOnly(next.schedule)) {
      revert();
      setMutationError("Couldn’t save changes: an automation needs instructions and a trigger.");
      return false;
    }
    const outdated = { failed: false };
    const saved = await saves.run(
      async () => {
        try {
          const updated = await updateAutomation(taskId, buildPayload(next));
          if (seq === saveSeq.current) markSaved(updated);
        } catch (error) {
          if (seq !== saveSeq.current) {
            outdated.failed = true;
            return;
          }
          revert();
          throw error;
        }
      },
      {
        describe: (error) => `Couldn’t save changes. ${reportActionFailure("save changes", error)}`,
        onError: setMutationError
      }
    );
    return saved && !outdated.failed;
  };

  const create = async () => {
    if (!mutable || busy || !valid || setup === null) return;
    const payload = {
      ...buildCreatePayload(form, setup),
      ...(sharedChat ? {} : { approval_mode: draftMode })
    };
    await actions.runAs(
      "create",
      async () => {
        const created = await createAutomation(payload);
        onDirtyChange?.(false);
        onCreated(created);
      },
      (error) => `Couldn’t create automation. ${reportActionFailure("create automation", error)}`
    );
  };

  const toggle = async () => {
    if (!mutable || !taskId || busy || unsaved) return;
    await actions.runAs(
      "toggle",
      async () => {
        await toggleAutomation(taskId);
      },
      (error) => `Couldn’t update automation. ${reportActionFailure("update automation", error)}`
    );
  };

  const run = async () => {
    if (!mutable || !taskId || busy || unsaved || !automation?.enabled || running) return;
    await actions.runAs(
      "run",
      async () => {
        await runAutomation(taskId);
      },
      (error) => `Couldn’t start this run. ${reportActionFailure("start this run", error)}`
    );
  };

  const stop = async () => {
    if (!canStop || stopSent || busy) return;
    await actions.runAs(
      "stop",
      async () => {
        await cancelRun(stopTarget.runId, stopTarget.sessionId);
        setStopSent(true);
      },
      (error) => `Couldn’t stop this run. ${reportActionFailure("stop this run", error)}`
    );
  };

  const reset = async (setting: SystemAutomationSetting) => {
    if (!mutable || !taskId || busy || unsaved) return;
    await actions.runAs(
      "reset",
      async () => {
        markSaved(await resetAutomationSetting(taskId, setting));
      },
      (error) => `Couldn’t reset this setting. ${reportActionFailure("reset this setting", error)}`
    );
  };

  const remove = async () => {
    if (!mutable || !taskId || busy) return;
    await actions.runAs(
      "delete",
      async () => {
        await deleteAutomation(taskId);
        setDeleteConfirmOpen(false);
        onDirtyChange?.(false);
        onDeleted?.();
      },
      (error) => `Couldn’t delete automation. ${reportActionFailure("delete automation", error)}`
    );
  };

  const updateForm: typeof updateFormFields = (patch) => {
    clearMutationError();
    updateFormFields(patch);
  };

  const openRunContextMenu = useCallback(
    (run: AutomationRun, runTitle: string, position: ContextMenuPosition) => {
      if (!onOpenRun && !(run.chat_session_id && openRunChat)) return;
      setRunContextMenu({ run, runTitle, ...position });
    },
    [onOpenRun, openRunChat]
  );

  const openRunResult = useCallback(
    (run: AutomationRun, runTitle: string) => {
      onOpenRun?.(run, runTitle);
    },
    [onOpenRun]
  );

  const openRunDestination = useCallback(
    (run: AutomationRun, runTitle: string) => {
      if (run.chat_session_id && openRunChat) {
        openRunChat(run.chat_session_id);
        return;
      }
      openRunResult(run, runTitle);
    },
    [openRunChat, openRunResult]
  );

  useEffect(() => {
    if (!openLatestRun || runs === null) return;
    onLatestRunConsumed?.();
    const run = runs[0];
    if (!run) return;
    const stamp = runStampParts(run.started_at);
    openRunDestination(run, `${stamp.day} ${stamp.time}`.trim());
  }, [onLatestRunConsumed, openLatestRun, openRunDestination, runs]);

  const runContextEntries = useMemo<MenuEntry[]>(() => {
    if (!runContextMenu) return [];
    return runMenuEntries({
      run: runContextMenu.run,
      runTitle: runContextMenu.runTitle,
      sessions,
      mutable,
      onOpenRunChannel: openRunChat,
      onOpenResult: onOpenRun ? openRunResult : undefined,
      onStopFailed: (error) =>
        setMutationError(`Couldn’t stop this run. ${reportActionFailure("stop this run", error)}`)
    });
  }, [mutable, onOpenRun, openRunChat, openRunResult, runContextMenu, sessions, setMutationError]);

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
    descriptionState === "loading" ? "Writing a short description…" : "Description unavailable.";
  const summaryText =
    form.description?.trim() ||
    (seed.kind === "draft" ? "Choose instructions and a trigger." : pendingDescription);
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
            placeholder="Untitled automation"
            onChange={(name) => updateForm({ name })}
            onCommit={() => {
              if (seed.kind === "existing" && dirty && !saving) void persist({});
            }}
            readOnly={builtin}
            autoFocus={seed.kind === "draft" && !seed.preset}
          />
        }
        actions={
          seed.kind === "existing" ? (
            <>
              {automation?.automation_ref && (
                <AskAutomationMenu
                  scope="single"
                  automationRef={automation.automation_ref}
                  name={automation.name}
                  disabled={Boolean(busy)}
                />
              )}
              <Button
                iconOnly
                active={moreMenu !== null}
                aria-label="More automation actions"
                title="More"
                onClick={(event) => setMoreMenu(moreMenu ? null : menuUnder(event, "end"))}
              >
                <MoreHorizontal size={ICON.MD} />
              </Button>
              <Button
                size="md"
                className="automation-detail__pause"
                onClick={() => void toggle()}
                disabled={!mutable || Boolean(busy) || unsaved}
                aria-describedby="automation-timing-status"
              >
                <BlurSwap swapKey={pauseLabel}>{pauseLabel}</BlurSwap>
              </Button>
              {(automation?.manual_run === true || canStop) && (
                <Button
                  variant={unsaved ? "secondary" : "primary"}
                  size="md"
                  disabled={
                    canStop
                      ? stopSent || Boolean(busy)
                      : !mutable ||
                        !automation?.enabled ||
                        running ||
                        runCompleted ||
                        unsaved ||
                        Boolean(busy)
                  }
                  onClick={() => void (canStop ? stop() : run())}
                >
                  <DynamicIconSwap
                    swapKey={canStop && !stopSent && busy !== "stop" ? "stop" : runVisualState}
                  >
                    <RunButtonGlyph
                      stop={canStop && !stopSent && busy !== "stop"}
                      state={runVisualState}
                    />
                  </DynamicIconSwap>
                  <BlurSwap swapKey={runLabel}>{runLabel}</BlurSwap>
                </Button>
              )}
            </>
          ) : undefined
        }
      />

      <SurfaceBody>
        <div className="automation-detail__intro">
          {/* "Writing a short description…" becomes the paragraph: a block swap. */}
          <BlurSwap variant="block" swapKey={summaryText}>
            <p className="automation-detail__summary">{summaryText}</p>
          </BlurSwap>
          {timing !== null && (
            <p id="automation-timing-status" className="automation-detail__next-run">
              <BlurSwap swapKey={timing}>{timing}</BlurSwap>
            </p>
          )}
        </div>
        {pendingApprovals && (
          <Callout
            tone="warn"
            title="Approval waiting"
            action={
              <Button
                variant="quiet"
                size="sm"
                onClick={() => {
                  void openRunApprovalAt(pendingApprovals.first)
                    .then((result) => {
                      if (result === "resolved") void fetchAutomations();
                    })
                    .catch((error: unknown) =>
                      showNotice({
                        title: "Couldn’t open approval",
                        detail: reportActionFailure("open approval", error),
                        status: { word: "failed", tone: "danger" }
                      })
                    );
                }}
              >
                Open in chat
              </Button>
            }
          >
            {pendingApprovals.count === 1
              ? "1 approval waiting."
              : `${pendingApprovals.count} approvals waiting.`}
          </Callout>
        )}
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
        {seed.kind === "draft" && !form.prompt.trim() && (
          <div className="automation-detail__templates">
            <span>Start with a template</span>
            <div>
              {templates.map((template) => (
                <Button
                  key={template.id}
                  size="sm"
                  leadingIcon={template.icon}
                  onClick={() => {
                    clearMutationError();
                    replaceForm(formFromPreset(template.payload));
                  }}
                >
                  {template.name}
                </Button>
              ))}
            </div>
          </div>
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

      {/* Changes save as they are picked; only a new automation has something
        to commit, so only a draft has a footer. */}
      {seed.kind === "draft" && (
        <SurfaceFoot>
          <Button variant="quiet" onClick={onDiscardDraft} disabled={busy === "create"}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => void create()}
            disabled={!mutable || !valid || busy === "create"}
          >
            {busy === "create" ? "Creating" : "Create"}
          </Button>
        </SurfaceFoot>
      )}

      <ContextMenu
        state={runContextMenu}
        onClose={() => setRunContextMenu(null)}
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
        deleting={busy === "delete"}
        mutable={mutable}
        onCancel={() => setDeleteConfirmOpen(false)}
        onConfirm={() => void remove()}
      />
    </SurfacePage>
  );
}
