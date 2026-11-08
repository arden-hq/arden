import { EmptyMessage } from "@/components/layout/EmptyMessage";
import { useMutationState } from "@/hooks/useMutationState";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { SurfaceBody, SurfaceHead } from "@/components/layout/Layout";
import { useViewStore } from "@/stores/view";
import { automationsRemote } from "@/stores/server-lists";
import { ArrowLeft02, TimeSchedule } from "@/components/icons";
import { useStore } from "@/stores";
import { panelOf } from "@/stores/workspace";
import {
  deleteAutomation,
  duplicateAutomation,
  fetchAutomations,
  runAutomation,
  runAutomationWithEvent,
  toggleAutomation
} from "@/actions/automations";
import { listAutomationRunsApi } from "@/api/automations";
import { isApiStatus } from "@/api/core";
import { SkippedRunPeekBody } from "@/features/automations/components/SkippedRunPeek";
import { runStampParts } from "@/features/automations/components/runStampParts";
import { cancelRun } from "@/api/chat";
import { goBack, navigateToDestination } from "@/actions/navigation";
import { setNavigationGuard } from "@/lib/navigation/navigationGuard";
import { switchSession } from "@/actions/sessions";
import type { Automation, AutomationRun } from "@/api/types";
import type { CreateAutomationInput } from "@arden-hq/protocol/automations";
import { AutomationRail } from "@/features/automations/components/AutomationRail";
import { groupAutomations } from "@/features/automations/components/automationGroups";
import { AutomationsPlaceHead } from "@/features/automations/components/AutomationsPlaceHead";
import { AutomationDetail } from "@/features/automations/components/AutomationDetail";
import type { DetailSeed } from "@/features/automations/hooks/useAutomationForm";
import { AutomationsHome } from "@/features/automations/components/AutomationsHome";
import { NewAutomationMenu } from "@/features/automations/components/NewAutomationMenu";
import { AutomationDeleteDialog } from "@/features/automations/components/AutomationDeleteDialog";
import { Button } from "@/components/ui/Button";
import { Markdown } from "@/components/ui/Markdown";
import { TabPanels } from "@/components/ui/TabPanels";
import { WikiLinks } from "@/components/domain/WikiLinks";
import { SidebarPlacePortal } from "@/components/workspace/SidebarPlaceSlot";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { WorkspaceResizeHandle } from "@/components/workspace/WorkspaceResizeHandle";
import { localWidth } from "@/hooks/useDragWidth";
import { useLatest } from "@/lib/react/useLatest";
import { useRetainedWhile } from "@/hooks/useRetainedWhile";
import { PeekSurface } from "@/components/workspace/PeekSurface";
import { ICON } from "@/lib/theme/icons";
import "./automations-workspace.css";
import { showToast } from "@/lib/toast/toast";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { ROW_REACH } from "@/components/ui/ListRow";

type Draft = { key: number; preset: CreateAutomationInput | null };

type Intent =
  | { kind: "back" }
  | { kind: "channel"; sessionId: string }
  | { kind: "close" }
  | { kind: "discard-draft" }
  | { kind: "new"; preset: CreateAutomationInput | null }
  | { kind: "select"; taskId: string }
  /* The pane with nothing selected: the Automations overview, not the app Home. */
  | { kind: "overview" }
  // Navigation that started outside this route (⌘[, Escape, the shell's back
  // control) and was held by the unsaved-draft guard. Confirming replays it.
  | { kind: "leave"; resume: () => void };

type RunPeek = { run: AutomationRun; runTitle: string };

const RUNS_READ = 50;

function reportAutomationActionFailure(
  action: string,
  automation: Automation,
  error: unknown
): void {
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

const RESULT_PEEK_WIDTH = localWidth("arden.desktop.automations.resultPeekWidth", 420);
const documentRoot = () => document.documentElement;

function AutomationRunPeek({
  view,
  latestRuns,
  onRunWithEvent,
  onOpenRun,
  onOpenChat,
  onClose
}: {
  view: RunPeek | null;
  latestRuns: readonly AutomationRun[] | null;
  onRunWithEvent: (run: AutomationRun) => Promise<void>;
  onOpenRun: (taskId: string, runId: number) => void;
  onOpenChat: (sessionId: string) => void;
  onClose: () => void;
}) {
  const visibleView = useRetainedWhile(view !== null, view);
  if (!visibleView) return null;
  const fresh = latestRuns?.find((run) => run.id === visibleView.run.id);
  const run = fresh?.skipped?.ran ? fresh : visibleView.run;
  const skip = run.skipped;
  const title = `${skip === null ? "" : "Skipped, "}${visibleView.runTitle}`;

  const content =
    run.status === "failed"
      ? `## Run failed\n\n${run.error ?? "No error was recorded."}`
      : (run.result ?? "_This run completed without output._");

  return (
    <PeekSurface
      open={view != null}
      className="automation-result-peek"
      flow="grid"
      ariaLabel="Run result"
      onClose={onClose}
      layer="automation-result-peek"
      closeOnOutsidePointerDown
      outsidePointerDownIgnoreSelector=".surface-popover, [data-run-peek-owner]"
    >
      {/* Run output is whatever the automation produced — wide tables of
       * archived sessions, diffs, logs. A fixed width truncated them with
       * nowhere to go, so the pane drags like the memory context pane. */}
      <WorkspaceResizeHandle
        target={documentRoot}
        cssVar="--automation-result-peek-w"
        store={RESULT_PEEK_WIDTH}
        min={320}
        max={900}
        edge="start"
        label="Resize run result"
        className="max-[900px]:hidden"
      />
      <SurfaceHead
        title={title}
        titleText={`${skip === null ? "" : "Skipped, "}${visibleView.runTitle}`}
        onClose={onClose}
        closeLabel="Close run result"
      />
      <SurfaceBody kind="peek">
        {skip === null ? (
          <WikiLinks>
            <Markdown content={content} />
          </WikiLinks>
        ) : (
          <SkippedRunPeekBody
            skip={skip}
            onRunWithEvent={() => onRunWithEvent(run)}
            onOpenRun={(runId) => onOpenRun(run.task_id, runId)}
            onOpenChat={onOpenChat}
            onOpenPage={(path) => void navigateToDestination({ kind: "memory", path })}
          />
        )}
      </SurfaceBody>
    </PeekSurface>
  );
}

export function AutomationsModal({ failures }: { readonly failures: ReactNode }) {
  return <AutomationsWorkspace failures={failures} />;
}

function AutomationsWorkspace({ failures }: { readonly failures: ReactNode }) {
  const allAutomations = automationsRemote.useValue();
  const target = useStore((state) => panelOf(state.workspace, "automations")?.target ?? null);
  const clearPanelTarget = useStore((state) => state.clearPanelTarget);

  const headRef = useRef<HTMLDivElement>(null);
  const workspaceRef = useRef<HTMLElement>(null);
  const draftSequence = useRef(0);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [search, setSearch] = useState<string | undefined>(undefined);
  const [compactDetail, setCompactDetail] = useState(false);
  const [detailDirty, setDetailDirty] = useState(false);
  const detailDirtyRef = useLatest(detailDirty);
  const [pendingIntent, setPendingIntent] = useState<Intent | null>(null);
  const [runPeek, setRunPeek] = useState<RunPeek | null>(null);
  const [latestRuns, setLatestRuns] = useState<AutomationRun[] | null>(null);
  const [openLatestRun, setOpenLatestRun] = useState(false);
  const [detailAxis, setDetailAxis] = useState<"x" | "y">("y");
  const [detailDirection, setDetailDirection] = useState(1);

  const automations = allAutomations;
  const selected = useMemo(
    () => automations?.find((automation) => automation.task_id === selectedId) ?? null,
    [automations, selectedId]
  );
  const emptyState = useMemo(() => {
    if (!automations) return null;
    const groups = groupAutomations(automations);
    if (groups.user.length > 0) return null;
    return {
      detail: "Choose a template or write instructions."
    };
  }, [automations]);
  const selectedSeed: DetailSeed | null = selected
    ? { kind: "existing", automation: selected }
    : null;
  const seed: DetailSeed | null = draft ? { kind: "draft", preset: draft.preset } : selectedSeed;
  const selectedKey = selected ? selected.task_id : "home";
  const detailKey = draft ? `draft-${draft.key}` : selectedKey;
  const executeIntent = useCallback(
    (intent: Intent) => {
      setPendingIntent(null);
      setRunPeek(null);

      if (intent.kind === "back") {
        setCompactDetail(false);
        return;
      }
      setDetailDirty(false);
      if (intent.kind === "close") {
        void goBack();
        return;
      }
      if (intent.kind === "leave") {
        intent.resume();
        return;
      }
      if (intent.kind === "channel") {
        void switchSession(intent.sessionId);
        return;
      }
      if (intent.kind === "discard-draft") {
        setDetailAxis("y");
        setDetailDirection(1);
        setDraft(null);
        setCompactDetail(false);
        return;
      }
      if (intent.kind === "overview") {
        setDetailAxis("y");
        setDetailDirection(-1);
        setDraft(null);
        setSelectedId(null);
        setCompactDetail(false);
        return;
      }
      if (intent.kind === "select") {
        const currentIndex =
          automations?.findIndex((automation) => automation.task_id === selectedId) ?? -1;
        const nextIndex =
          automations?.findIndex((automation) => automation.task_id === intent.taskId) ?? -1;
        setDetailAxis("y");
        setDetailDirection(currentIndex >= 0 && nextIndex < currentIndex ? -1 : 1);
        setDraft(null);
        setSelectedId(intent.taskId);
        setCompactDetail(true);
        return;
      }

      draftSequence.current += 1;
      setDetailAxis("x");
      setDetailDirection(1);
      setDraft({ key: draftSequence.current, preset: intent.preset });
      setCompactDetail(true);
    },
    [automations, selectedId]
  );

  const requestIntent = useCallback(
    (intent: Intent) => {
      if (intent.kind === "back") {
        executeIntent(intent);
        return;
      }
      if (detailDirty) {
        setPendingIntent(intent);
        return;
      }
      executeIntent(intent);
    },
    [detailDirty, executeIntent]
  );

  const setPanelCurrent = useStore((state) => state.setPanelCurrent);
  useEffect(() => {
    if (draft) return;
    setPanelCurrent("automations", selectedId);
  }, [draft, selectedId, setPanelCurrent]);

  useEffect(() => {
    setNavigationGuard((resume) => {
      if (!detailDirtyRef.current) return true;
      setPendingIntent({ kind: "leave", resume });
      return false;
    });
    return () => setNavigationGuard(null);
  }, [detailDirtyRef]);

  const runRailAutomation = useCallback(async (automation: Automation) => {
    try {
      await runAutomation(automation.task_id);
    } catch (error) {
      reportAutomationActionFailure("run", automation, error);
    }
  }, []);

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
    const runs = await listAutomationRunsApi(run.task_id, RUNS_READ).catch(() => null);
    if (runs !== null) setLatestRuns(runs);
  }, []);

  const openRunById = useCallback(
    async (taskId: string, runId: number) => {
      const known = latestRuns?.find((run) => run.id === runId);
      const run =
        known ??
        (await listAutomationRunsApi(taskId, RUNS_READ).catch(() => [])).find(
          (candidate) => candidate.id === runId
        );
      if (run === undefined) return;
      if (run.chat_session_id) {
        requestIntent({ kind: "channel", sessionId: run.chat_session_id });
        return;
      }
      const stamp = runStampParts(run.started_at);
      setRunPeek({ run, runTitle: `${stamp.day} ${stamp.time}`.trim() });
    },
    [latestRuns, requestIntent]
  );

  const duplicateRailAutomation = useCallback(
    async (automation: Automation) => {
      try {
        const duplicate = await duplicateAutomation(automation);
        requestIntent({ kind: "select", taskId: duplicate.task_id });
      } catch (error) {
        reportAutomationActionFailure("duplicate", automation, error);
      }
    },
    [requestIntent]
  );

  const toggleRailAutomation = useCallback(async (automation: Automation) => {
    try {
      await toggleAutomation(automation.task_id);
    } catch (error) {
      reportAutomationActionFailure(automation.enabled ? "pause" : "resume", automation, error);
    }
  }, []);

  const stopRailAutomation = useCallback(async (automation: Automation) => {
    const sessionId = automation.chat?.session_id ?? null;
    try {
      await cancelRun(null, sessionId);
    } catch (error) {
      reportAutomationActionFailure("stop", automation, error);
    }
  }, []);

  const [deleteTarget, setDeleteTarget] = useState<Automation | null>(null);
  const { busy: deleting, run: runDelete } = useMutationState();
  const deleteRailAutomation = async (automation: Automation) => {
    await runDelete(
      async () => {
        await deleteAutomation(automation.task_id);
        setDeleteTarget(null);
        if (selectedId === automation.task_id) {
          setSelectedId(null);
          setDetailDirty(false);
          setCompactDetail(false);
        }
      },
      { onError: (_message, error) => reportAutomationActionFailure("delete", automation, error) }
    );
  };

  useEffect(() => {
    void fetchAutomations();
  }, []);

  const newAutomationRequested = useViewStore((state) => state.newAutomationRequested);
  const setNewAutomationRequested = useViewStore((state) => state.setNewAutomationRequested);
  useEffect(() => () => setNewAutomationRequested(false), [setNewAutomationRequested]);

  useEffect(() => {
    if (!target || !automations?.some((automation) => automation.task_id === target.id)) return;
    // oxlint-disable-next-line react-hooks-js/set-state-in-effect -- the deep-link target is consumed in one step: the local selection is set and the store target cleared
    setDraft(null);
    setDetailAxis("y");
    setDetailDirection(1);
    setSelectedId(target.id);
    setCompactDetail(true);
    setOpenLatestRun(target.run === "latest");
    clearPanelTarget("automations");
  }, [automations, clearPanelTarget, target]);

  const homePane = automations ? (
    <AutomationsHome
      automations={automations}
      onSelect={(taskId) => requestIntent({ kind: "select", taskId })}
      onOpenLatestRun={(taskId) => {
        setOpenLatestRun(true);
        requestIntent({ kind: "select", taskId });
      }}
      onOpenChannel={(sessionId) => requestIntent({ kind: "channel", sessionId })}
      onRunNow={(automation) => void runRailAutomation(automation)}
      onToggle={(automation) => void toggleRailAutomation(automation)}
      onNew={(preset) => requestIntent({ kind: "new", preset })}
      onBrowseTemplates={() => setNewOpen(true)}
    />
  ) : null;
  const idlePane = emptyState ? (
    <section className="automation-workspace__empty reading-column">
      <EmptyMessage
        kind="automation"
        illustration={<TimeSchedule size={ICON.HERO} aria-hidden="true" />}
        title="No automations yet"
        detail={emptyState.detail}
        actions={
          <>
            <Button onClick={() => setNewOpen(true)}>Browse templates</Button>
            <Button variant="quiet" onClick={() => requestIntent({ kind: "new", preset: null })}>
              Start from scratch
            </Button>
          </>
        }
      />
    </section>
  ) : (
    homePane
  );

  return (
    <section
      aria-label="Automations"
      ref={workspaceRef}
      className={`automation-workspace${compactDetail ? " automation-workspace--detail" : ""}`}
    >
      {/* The list is the sidebar's Automations place (owner-approved draft,
          2026-09-26): it draws under the sidebar's tabs, and this page keeps
          its selection, search and unsaved-draft guard. */}
      <SidebarPlacePortal>
        <div className="automations-place">
          <AutomationsPlaceHead
            ref={headRef}
            automations={automations}
            atHome={!draft && selectedId === null}
            onHome={() => requestIntent({ kind: "overview" })}
            search={search}
            onSearch={setSearch}
          />
          <EdgeScroll className={`sidebar-place__scroll workspace-rail__scroll ${ROW_REACH}`}>
            <AutomationRail
              automations={automations}
              selectedId={draft ? null : selectedId}
              search={search}
              onSelect={(taskId) => requestIntent({ kind: "select", taskId })}
              onRunNow={(automation) => void runRailAutomation(automation)}
              onDuplicate={(automation) => void duplicateRailAutomation(automation)}
              onToggle={(automation) => void toggleRailAutomation(automation)}
              onStop={(automation) => void stopRailAutomation(automation)}
              onOpenChannel={(sessionId) => requestIntent({ kind: "channel", sessionId })}
              onDelete={setDeleteTarget}
            />
            {failures}
          </EdgeScroll>
        </div>
      </SidebarPlacePortal>

      <main className="automation-workspace__main">
        <Button
          className="automation-workspace__back"
          variant="quiet"
          leadingIcon={ArrowLeft02}
          onClick={() => requestIntent({ kind: "back" })}
        >
          Automations
        </Button>
        <TabPanels value={detailKey} direction={detailDirection} axis={detailAxis} size="fill">
          {seed ? (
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
                setCompactDetail(false);
              }}
              onDirtyChange={setDetailDirty}
              onOpenChannel={(sessionId) => requestIntent({ kind: "channel", sessionId })}
              onOpenRunChannel={(sessionId) => requestIntent({ kind: "channel", sessionId })}
              onDuplicate={
                seed.kind === "existing"
                  ? () => void duplicateRailAutomation(seed.automation)
                  : undefined
              }
              onOpenRun={(run, runTitle) => setRunPeek({ run, runTitle })}
              onRunsRead={setLatestRuns}
              onOpenTrigger={() => setRunPeek(null)}
              openLatestRun={openLatestRun}
              onLatestRunConsumed={() => setOpenLatestRun(false)}
            />
          ) : (
            idlePane
          )}
        </TabPanels>
      </main>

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
          if (deleteTarget) void deleteRailAutomation(deleteTarget);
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
    </section>
  );
}
