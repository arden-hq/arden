import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import {
  deleteAutomation,
  duplicateAutomation,
  fetchAutomations,
  runAutomation,
  runAutomationWithEvent,
  toggleAutomation
} from "@/actions/automations";
import { goBack, openChatUnguarded } from "@/actions/navigation";
import { listAutomationRunsApi } from "@/api/automations";
import { cancelRun } from "@/api/chat";
import { isApiStatus } from "@/api/core";
import type { Automation, AutomationRun } from "@/api/types";
import { ArrowLeft02, TimeSchedule } from "@/components/icons";
import { EmptyMessage } from "@/components/layout/EmptyMessage";
import { ViewFill } from "@/components/layout/ViewFill";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { TabPanels } from "@/components/ui/TabPanels";
import { SidebarPlacePortal } from "@/components/workspace/SidebarPlaceSlot";
import { automationChatId } from "@/domain/automation/automationFilters";
import {
  AutomationDeleteDialog,
  AutomationDetail
} from "@/features/automations/components/AutomationDetail";
import {
  AutomationRail,
  AutomationsPlaceHead
} from "@/features/automations/components/AutomationRail";
import { NewAutomationMenu } from "@/features/automations/components/NewAutomationMenu";
import {
  AutomationRunPeek,
  type RunPeek
} from "@/features/automations/components/AutomationRunPeek";
import { AutomationsHome } from "@/features/automations/components/AutomationsHome";
import type { DetailSeed } from "@/features/automations/hooks/useAutomationDetail";
import { runChatSessionId, runTitleOf } from "@/features/automations/lib/automationRuns";
import { groupAutomations } from "@/features/automations/lib/schedule";
import type { AutomationPreset } from "@/features/automations/lib/templates";
import { useMutationState } from "@/hooks/useMutationState";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { setNavigationGuard } from "@/lib/navigation/navigationGuard";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useLatest } from "@/lib/react/useLatest";
import { useMirror } from "@/lib/react/useMirror";
import { useOnMount } from "@/lib/react/useOnMount";
import { useSubscription } from "@/lib/react/useSubscription";
import { ICON } from "@/lib/theme/icons";
import { showToast } from "@/lib/toast/toast";
import { useStore } from "@/stores";
import { automationsRemote } from "@/stores/server-lists";
import { useViewStore } from "@/stores/view";
import { panelOf } from "@/stores/workspace";

type Intent =
  | { kind: "back" }
  | { kind: "channel"; sessionId: string }
  | { kind: "close" }
  | { kind: "discard-draft" }
  | { kind: "new"; preset: AutomationPreset | null }
  | { kind: "select"; taskId: string }
  | { kind: "overview" }
  | { kind: "leave"; resume: () => void };

function reportActionError(action: string, automation: Automation, error: unknown): void {
  showToast({
    id: `automation-${action}-fail:${automation.task_id}:${Date.now()}`,
    title: `Couldn’t ${action} automation`,
    detail: reportActionFailure(`${action} automation`, error, {
      context: { taskId: automation.task_id }
    }),
    status: "failed",
    target: { kind: "automation" }
  });
}

export function AutomationsModal({
  failures
}: {
  readonly failures: ReactNode;
}): React.JSX.Element {
  const automations = automationsRemote.useValue();
  const target = useStore((s) => panelOf(s.workspace, "automations")?.target ?? null);
  const clearPanelTarget = useStore((s) => s.clearPanelTarget);
  const setPanelCurrent = useStore((s) => s.setPanelCurrent);
  const newAutomationRequested = useViewStore((s) => s.newAutomationRequested);
  const setNewAutomationRequested = useViewStore((s) => s.setNewAutomationRequested);

  const headRef = useRef<HTMLDivElement>(null);
  const draftSeq = useRef(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ key: number; preset: AutomationPreset | null } | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [search, setSearch] = useState<string | undefined>(undefined);
  const [detailDirty, setDetailDirty] = useState(false);
  const detailDirtyRef = useLatest(detailDirty);
  const [pendingIntent, setPendingIntent] = useState<Intent | null>(null);
  const [runPeek, setRunPeek] = useState<RunPeek | null>(null);
  const [latestRuns, setLatestRuns] = useState<AutomationRun[] | null>(null);
  const [openLatestRun, setOpenLatestRun] = useState(false);
  const [detailAxis, setDetailAxis] = useState<"x" | "y">("y");
  const [detailDirection, setDetailDirection] = useState(1);
  const [deleteTarget, setDeleteTarget] = useState<Automation | null>(null);
  const { busy: deleting, run: runDelete } = useMutationState();

  const selected = useMemo(
    () => automations?.find((a) => a.task_id === selectedId) ?? null,
    [automations, selectedId]
  );
  const emptyState = useMemo(
    () => automations != null && groupAutomations(automations).user.length === 0,
    [automations]
  );
  let seed: DetailSeed | null = null;
  if (draft) seed = { kind: "draft", preset: draft.preset };
  else if (selected) seed = { kind: "existing", automation: selected };

  const executeIntent = useCallback(
    (intent: Intent) => {
      setPendingIntent(null);
      setRunPeek(null);
      if (intent.kind === "back") return;
      setDetailDirty(false);
      switch (intent.kind) {
        case "close":
          void goBack();
          return;
        case "leave":
          intent.resume();
          return;
        case "channel":
          void openChatUnguarded(intent.sessionId);
          return;
        case "discard-draft":
          setDetailAxis("y");
          setDetailDirection(1);
          setDraft(null);
          return;
        case "overview":
          setDetailAxis("y");
          setDetailDirection(-1);
          setDraft(null);
          setSelectedId(null);
          return;
        case "select": {
          const curIdx = automations?.findIndex((a) => a.task_id === selectedId) ?? -1;
          const nextIdx = automations?.findIndex((a) => a.task_id === intent.taskId) ?? -1;
          setDetailAxis("y");
          setDetailDirection(curIdx >= 0 && nextIdx < curIdx ? -1 : 1);
          setDraft(null);
          setSelectedId(intent.taskId);
          return;
        }
        case "new":
          draftSeq.current += 1;
          setDetailAxis("x");
          setDetailDirection(1);
          setDraft({ key: draftSeq.current, preset: intent.preset });
      }
    },
    [automations, selectedId]
  );

  const requestIntent = useCallback(
    (intent: Intent) => {
      if (intent.kind !== "back" && detailDirty) setPendingIntent(intent);
      else executeIntent(intent);
    },
    [detailDirty, executeIntent]
  );

  useMirror(
    selectedId,
    (id) => {
      if (!draft) setPanelCurrent("automations", id);
    },
    { restartOn: [draft, setPanelCurrent] }
  );
  useSubscription(() => {
    setNavigationGuard((resume) => {
      if (!detailDirtyRef.current) return true;
      setPendingIntent({ kind: "leave", resume });
      return false;
    });
    return () => setNavigationGuard(null);
  }, [detailDirtyRef]);
  useOnMount(() => {
    void fetchAutomations();
  });
  useSubscription(() => () => setNewAutomationRequested(false), [setNewAutomationRequested]);

  useAfterLayout(() => {
    if (!target || !automations?.some((a) => a.task_id === target.id)) return;
    setDraft(null);
    setDetailAxis("y");
    setDetailDirection(1);
    setSelectedId(target.id);
    setOpenLatestRun(target.run === "latest");
    clearPanelTarget("automations");
  }, [automations, clearPanelTarget, target]);

  const runRailAction = useCallback(
    async (action: string, automation: Automation, fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (error) {
        reportActionError(action, automation, error);
      }
    },
    []
  );

  const runWithEvent = useCallback(async (run: AutomationRun) => {
    try {
      await runAutomationWithEvent(run.task_id, run.id);
    } catch (error) {
      if (!isApiStatus(error, 409)) {
        showToast({
          id: `automation-run-with-event-fail:${run.task_id}:${run.id}`,
          title: "Couldn’t run with this event",
          detail: isApiStatus(error, 404)
            ? "This event is no longer in Activity."
            : reportActionFailure("run with this event", error, {
                context: { taskId: run.task_id }
              }),
          status: "failed",
          target: { kind: "automation" }
        });
        return;
      }
    }
    const runs = await listAutomationRunsApi(run.task_id, 50).catch(() => null);
    if (runs !== null) setLatestRuns(runs);
  }, []);

  const openRunById = useCallback(
    async (taskId: string, runId: number) => {
      const run =
        latestRuns?.find((r) => r.id === runId) ??
        (await listAutomationRunsApi(taskId, 50).catch(() => [])).find((r) => r.id === runId);
      if (!run) return;
      const chatId = runChatSessionId(run);
      if (chatId !== null) requestIntent({ kind: "channel", sessionId: chatId });
      else setRunPeek({ run, runTitle: runTitleOf(run.started_at) });
    },
    [latestRuns, requestIntent]
  );

  const duplicateRail = useCallback(
    (a: Automation) =>
      void runRailAction("duplicate", a, async () => {
        const copy = await duplicateAutomation(a);
        requestIntent({ kind: "select", taskId: copy.task_id });
      }),
    [requestIntent, runRailAction]
  );

  let paneContent: ReactNode = null;
  if (seed) {
    paneContent = (
      <AutomationDetail
        seed={seed}
        onClose={() => requestIntent({ kind: "close" })}
        onCreated={(created) => {
          setDraft(null);
          setSelectedId(created.task_id);
          setDetailDirty(false);
        }}
        onDiscardDraft={() => requestIntent({ kind: "discard-draft" })}
        onDeleted={() => {
          setSelectedId(null);
          setDetailDirty(false);
        }}
        onDirtyChange={setDetailDirty}
        onOpenChannel={(sessionId) => requestIntent({ kind: "channel", sessionId })}
        onOpenRunChannel={(sessionId) => requestIntent({ kind: "channel", sessionId })}
        onDuplicate={seed.kind === "existing" ? () => duplicateRail(seed.automation) : undefined}
        onOpenRun={(run, runTitle) => setRunPeek({ run, runTitle })}
        onRunsRead={setLatestRuns}
        onOpenTrigger={() => setRunPeek(null)}
        openLatestRun={openLatestRun}
        onLatestRunConsumed={() => setOpenLatestRun(false)}
      />
    );
  } else if (emptyState) {
    paneContent = (
      <EmptyMessage
        kind="automation"
        illustration={<TimeSchedule size={ICON.HERO} aria-hidden="true" />}
        title="No automations yet"
        actions={
          <>
            <Button onClick={() => setNewOpen(true)}>Browse templates</Button>
            <Button variant="quiet" onClick={() => requestIntent({ kind: "new", preset: null })}>
              Start from scratch
            </Button>
          </>
        }
      />
    );
  } else if (automations) {
    paneContent = (
      <AutomationsHome
        automations={automations}
        onSelect={(taskId) => requestIntent({ kind: "select", taskId })}
        onOpenLatestRun={(taskId) => {
          setOpenLatestRun(true);
          requestIntent({ kind: "select", taskId });
        }}
        onOpenChannel={(sessionId) => requestIntent({ kind: "channel", sessionId })}
        onRunNow={(a) => void runRailAction("run", a, () => runAutomation(a.task_id))}
        onToggle={(a) =>
          void runRailAction(a.enabled ? "pause" : "resume", a, () => toggleAutomation(a.task_id))
        }
        onNew={(preset) => requestIntent({ kind: "new", preset })}
        onBrowseTemplates={() => setNewOpen(true)}
      />
    );
  }

  return (
    <ViewFill as="section" place="pane" label="Automations">
      <SidebarPlacePortal>
        <div>
          <AutomationsPlaceHead
            ref={headRef}
            automations={automations}
            atHome={!draft && selectedId === null}
            onHome={() => requestIntent({ kind: "overview" })}
            search={search}
            onSearch={setSearch}
          />
          <EdgeScroll look="rail">
            <AutomationRail
              automations={automations}
              selectedId={draft ? null : selectedId}
              search={search}
              onSelect={(taskId) => requestIntent({ kind: "select", taskId })}
              onRunNow={(a) => void runRailAction("run", a, () => runAutomation(a.task_id))}
              onDuplicate={duplicateRail}
              onToggle={(a) =>
                void runRailAction(a.enabled ? "pause" : "resume", a, () =>
                  toggleAutomation(a.task_id)
                )
              }
              onStop={(a) =>
                void runRailAction("stop", a, () => cancelRun(null, automationChatId(a)))
              }
              onOpenChannel={(sessionId) => requestIntent({ kind: "channel", sessionId })}
              onDelete={setDeleteTarget}
            />
            {failures}
          </EdgeScroll>
        </div>
      </SidebarPlacePortal>

      <ViewFill as="main" place="pane">
        <div
          data-no-drag=""
          className="hidden max-[46.25rem]:block max-[46.25rem]:absolute max-[46.25rem]:z-[var(--z-sticky)] max-[46.25rem]:top-[calc(var(--stage-chrome-center)-var(--control-size-md)/2)] max-[46.25rem]:left-[var(--stage-lead-clear)]"
        >
          <Button
            variant="quiet"
            leadingIcon={ArrowLeft02}
            onClick={() => requestIntent({ kind: "back" })}
          >
            Automations
          </Button>
        </div>
        <TabPanels
          value={draft ? `draft-${draft.key}` : (selected?.task_id ?? "home")}
          direction={detailDirection}
          axis={detailAxis}
          size="fill"
        >
          {paneContent}
        </TabPanels>
      </ViewFill>

      <NewAutomationMenu
        open={newOpen || newAutomationRequested}
        onClose={() => {
          setNewOpen(false);
          setNewAutomationRequested(false);
        }}
        anchor={headRef}
        onPick={(preset) => requestIntent({ kind: "new", preset })}
      />

      <AutomationRunPeek
        view={runPeek}
        latestRuns={latestRuns}
        onRunWithEvent={runWithEvent}
        onOpenRun={(taskId, runId) => void openRunById(taskId, runId)}
        onOpenChat={(sessionId) => requestIntent({ kind: "channel", sessionId })}
        onClose={() => setRunPeek(null)}
      />

      <AutomationDeleteDialog
        open={deleteTarget !== null}
        deleting={deleting}
        mutable
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (!deleteTarget) return;
          const targetAuto = deleteTarget;
          void runDelete(
            async () => {
              await deleteAutomation(targetAuto.task_id);
              setDeleteTarget(null);
              if (selectedId === targetAuto.task_id) {
                setSelectedId(null);
                setDetailDirty(false);
              }
            },
            { onError: (_m, error) => reportActionError("delete", targetAuto, error) }
          );
        }}
      />

      <ConfirmDialog
        open={pendingIntent != null}
        elevated
        title="Discard unsaved changes?"
        cancelLabel="Keep editing"
        confirmLabel="Discard changes"
        onCancel={() => setPendingIntent(null)}
        onConfirm={() => {
          if (pendingIntent) executeIntent(pendingIntent);
        }}
      />
    </ViewFill>
  );
}
