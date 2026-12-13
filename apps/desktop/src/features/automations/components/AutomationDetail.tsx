import {
  AUTOMATION_STATE_WORDS,
  automationState,
  type AutomationWaitingOn,
  type SystemAutomationSettings
} from "@arden-hq/protocol/automations";
import { countOf } from "@arden-hq/std/count";
import { AnimatePresence } from "motion/react";
import { useMemo, useState } from "react";
import { automationMenuEntries } from "@/actions/automationMenu";
import { fetchAutomations } from "@/actions/automations";
import { openRunApprovalAt } from "@/actions/run-approvals";
import { listAutomationRules } from "@/api/permissions";
import { sessionApprovalMode } from "@arden-hq/protocol/permissions";
import type { ChatApprovalMode } from "@arden-hq/protocol/chat";
import { ScopedRules } from "@/components/domain/rules/ScopedRules";
import { useRuleList } from "@/components/domain/rules/useRuleList";
import type { Automation, AutomationRun } from "@/api/types";
import { DetailIntro, DetailNote, DetailSummary, MetaText } from "@/components/layout/DetailText";
import { EditableTitle } from "@/components/layout/EditableTitle";
import {
  Card,
  Section,
  Stack,
  SurfaceBody,
  SurfaceHead,
  SurfacePage
} from "@/components/layout/Layout";
import { SurfaceFoot } from "@/components/layout/SurfaceFoot";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { TabPanels } from "@/components/ui/TabPanels";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import {
  manualRunAllowed,
  nextRunAt,
  runningSince,
  waitingOn
} from "@/domain/automation/automationFacts";
import { originAutomationId } from "@/domain/automation/automationFilters";
import { UNTITLED_AUTOMATION_NAME } from "@/domain/automation/automationName";
import { triggerSummary } from "@/domain/automation/triggerSchedule";
import {
  useAutomationDetail,
  type DetailSeed
} from "@/features/automations/hooks/useAutomationDetail";
import {
  runChatSessionId,
  runEndedAt,
  runSummary
} from "@/features/automations/lib/automationRuns";
import { automationName, formFromPreset } from "@/features/automations/lib/schedule";
import { TEMPLATES } from "@/features/automations/lib/templates";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { formatRelativeFromNow } from "@/lib/format/format";
import { showNotice } from "@/lib/toast/toast";
import { useStore } from "@/stores";
import { AutomationActivityLedger } from "./AutomationActivityLedger";
import { AutomationDetailActions } from "./AutomationDetailActions";
import { AutomationInstructions } from "./AutomationInstructions";
import { AutomationRunSetup } from "./AutomationRunSetup";

function AutomationPermissions({
  taskId,
  mutable,
  mode,
  spaceNames
}: {
  taskId: string;
  mutable: boolean;
  mode: ChatApprovalMode | undefined;
  spaceNames: Readonly<Record<string, string>>;
}) {
  const rules = useRuleList(`automation-rules:${taskId}`, () => listAutomationRules(taskId));
  return (
    <Section label="Permissions" fold>
      <ScopedRules
        list={{ kind: "automation", automation_id: taskId }}
        rules={rules}
        mutable={mutable}
        mode={mode}
        spaceNames={spaceNames}
      />
    </Section>
  );
}

export function AutomationDeleteDialog({
  open,
  deleting,
  mutable,
  onCancel,
  onConfirm
}: {
  open: boolean;
  deleting: boolean;
  mutable: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}): React.JSX.Element {
  return (
    <ConfirmDialog
      open={open}
      elevated
      title="Delete this automation?"
      message="Removes its schedule and run history from this view."
      cancelLabel="Cancel"
      confirmLabel={deleting ? "Deleting…" : "Delete automation"}
      busy={deleting}
      confirmDisabled={!mutable}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}

function automationTimingStatus(
  automation: Automation,
  trigger: string,
  planResumes?: string
): string {
  if (automation.pending_approvals.kind === "pending")
    return `${countOf(automation.pending_approvals.count, "request")} to review`;
  const state = automationState(automation);
  if (state === "asking_connection" || state === "asking_approval")
    return AUTOMATION_STATE_WORDS[state];
  if (automation.enabled && planResumes !== undefined)
    return `paused on your plan limit, resumes ${planResumes}`;
  if (!automation.enabled && runningSince(automation) !== null)
    return "future runs paused, current run continues";
  if (!automation.enabled) return "paused, no future runs scheduled";
  if (runningSince(automation) !== null) return "running now, Pause affects future runs";
  const next = nextRunAt(automation);
  return next !== null
    ? `${trigger}, next run ${formatRelativeFromNow(next)}`
    : `${trigger}, waiting for its trigger`;
}

function systemNote(system: SystemAutomationSettings): string {
  const changes = [
    "when it runs",
    ...(system.settable.includes("model") ? ["its model"] : []),
    ...(system.settable.includes("prompt") ? ["its instructions"] : [])
  ];
  const last = changes.pop();
  return `Built in. You can change ${changes.length === 0 ? last : `${changes.join(", ")} and ${last}`}, or pause it.`;
}

function runButtonLabel(
  state: "completed" | "running" | "idle",
  waiting: AutomationWaitingOn | null,
  canStop: boolean,
  stopping: boolean
): string {
  if (state === "completed") return "Completed";
  if (waiting === "approval") return "Review";
  if (waiting === "connection") return "Reconnect";
  if (state === "idle") return "Run now";
  if (!canStop) return "Running";
  return stopping ? "Stopping" : "Stop";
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
}): React.JSX.Element {
  const automation = seed.kind === "existing" ? seed.automation : null;
  const foldKey = automation?.task_id ?? "new";
  const system = automation?.kind === "system" ? automation.settings : null;
  const openRunChat = system === null ? onOpenRunChannel : undefined;
  const sessions = useStore((s) => s.sessions);
  const spaceRecords = useStore((s) => s.spaces.recordsById);
  const [moreMenu, setMoreMenu] = useState<MenuAt | null>(null);

  const awaitingConnection = useMemo(
    () =>
      new Set(
        sessions.filter((s) => (s.pending_connections_count ?? 0) > 0).map((s) => s.session_id)
      ),
    [sessions]
  );
  const spaceNames = useMemo(
    () => Object.fromEntries(Object.values(spaceRecords).map((s) => [s.space_id, s.name])),
    [spaceRecords]
  );

  const d = useAutomationDetail({
    seed,
    mutable,
    sessions,
    openLatestRun,
    onLatestRunConsumed,
    onDirtyChange,
    onCreated,
    onDeleted,
    onOpenRun,
    openRunChat,
    onRunsRead
  });

  const channel = automation
    ? (sessions.find((s) => originAutomationId(s) === automation.task_id) ?? null)
    : null;
  const dueAt = automation ? nextRunAt(automation) : null;
  let pauseLabel = automation?.enabled ? "Pause" : "Resume";
  if (d.busy === "toggle") pauseLabel = "Updating";
  let runVisualState: "completed" | "running" | "idle" = "idle";
  if (d.runCompleted) runVisualState = "completed";
  else if (d.running || d.busy === "run") runVisualState = "running";
  const runLabel = runButtonLabel(
    runVisualState,
    automation ? waitingOn(automation) : null,
    d.canStop,
    d.stopSent || d.busy === "stop"
  );

  const moreEntries = automation
    ? automationMenuEntries({
        automation,
        channelSessionId: channel && onOpenChannel ? channel.session_id : null,
        mutable: mutable && !d.busy,
        stoppable: d.canStop && !d.stopSent,
        runBlocked: !automation.enabled || d.running || d.runCompleted || d.unsaved,
        handlers: {
          openChannel: (id) => onOpenChannel?.(id),
          runNow: () => void d.run(),
          stop: () => void d.stop(),
          duplicate: () => onDuplicate?.(),
          toggle: () => void d.toggle(),
          delete: () => d.setDeleteConfirmOpen(true)
        },
        local: [{ id: "close", label: "Close automations", run: onClose }]
      })
    : [];

  let fallbackSummary = "Description unavailable.";
  if (seed.kind === "draft") fallbackSummary = "Choose instructions and a trigger.";
  else if (d.descriptionState === LOAD_PHASE.loading)
    fallbackSummary = "Writing a short description…";
  const summaryText = d.form.description?.trim() || fallbackSummary;
  const timing = automation
    ? automationTimingStatus(automation, triggerSummary(d.form.schedule, dueAt), d.planHold)
    : null;
  let ledgerKey = "loading";
  if (d.runsError) ledgerKey = `error:${d.runsError}`;
  else if (d.runs !== null) {
    ledgerKey =
      d.ledger
        .map((e) =>
          e.kind === "skips"
            ? `${e.key}:${e.runs.length}`
            : `run:${e.run.id}:${e.run.status}:${runEndedAt(e.run) ?? ""}`
        )
        .join("|") || "empty";
  }
  const pendingApprovals = automation?.pending_approvals;

  return (
    <SurfacePage kind="editor" labelledBy="automation-detail-title">
      <SurfaceHead
        title={
          <EditableTitle
            id="automation-detail-title"
            label="Automation name"
            value={d.form.name}
            placeholder={UNTITLED_AUTOMATION_NAME}
            onChange={(name) => d.updateForm({ name })}
            onCommit={() => {
              if (seed.kind === "existing" && d.dirty && !d.saving) void d.persist({});
            }}
            readOnly={Boolean(automation?.builtin)}
            autoFocus={seed.kind === "draft" && !seed.preset}
          />
        }
        actions={
          seed.kind === "existing" ? (
            <AutomationDetailActions
              automation={automation}
              busy={Boolean(d.busy)}
              moreOpen={moreMenu !== null}
              onMore={(event) => setMoreMenu(moreMenu ? null : menuUnder(event, "end"))}
              pauseLabel={pauseLabel}
              pauseDisabled={!mutable || Boolean(d.busy) || d.unsaved}
              onToggle={() => void d.toggle()}
              showRun={(automation !== null && manualRunAllowed(automation)) || d.canStop}
              runPrimary={!d.unsaved}
              runDisabled={
                d.canStop
                  ? d.stopSent || Boolean(d.busy)
                  : !mutable ||
                    !automation?.enabled ||
                    d.running ||
                    d.runCompleted ||
                    d.unsaved ||
                    Boolean(d.busy)
              }
              stopGlyph={d.canStop && !d.stopSent && d.busy !== "stop"}
              runVisualState={runVisualState}
              runLabel={runLabel}
              onRunOrStop={() => void (d.canStop ? d.stop() : d.run())}
            />
          ) : undefined
        }
      />

      <SurfaceBody>
        <DetailIntro>
          <BlurSwap variant="block" swapKey={summaryText}>
            <DetailSummary>{summaryText}</DetailSummary>
          </BlurSwap>
          {timing !== null && (
            <MetaText as="p" id="automation-timing-status">
              <BlurSwap swapKey={timing}>{timing}</BlurSwap>
            </MetaText>
          )}
        </DetailIntro>

        {pendingApprovals?.kind === "pending" && (
          <Callout
            tone="warn"
            title="Approval waiting"
            action={
              <Button
                variant="quiet"
                size="sm"
                onClick={() => {
                  void openRunApprovalAt(pendingApprovals.first)
                    .then((res) => {
                      if (res === "resolved") void fetchAutomations();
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
            prompt={d.form.prompt}
            automationName={automationName(d.form.name, d.form.prompt)}
            editable={mutable}
            onSave={(prompt) => d.persist({ prompt })}
            {...(system?.changed.includes("prompt") === true && mutable && !d.busy && !d.unsaved
              ? { onReset: () => void d.reset("prompt") }
              : {})}
          />
        )}
        {system !== null && <DetailNote>{systemNote(system)}</DetailNote>}

        {seed.kind === "draft" && !d.form.prompt.trim() && (
          <Stack>
            <span className="text-[length:var(--text-metadata)] font-semibold text-muted">
              Start with a template
            </span>
            <Stack row>
              {TEMPLATES.map((t) => (
                <Button
                  key={t.id}
                  size="sm"
                  leadingIcon={t.icon}
                  onClick={() => d.replaceForm(formFromPreset(t.payload))}
                >
                  {t.name}
                </Button>
              ))}
            </Stack>
          </Stack>
        )}

        <Section key={`${foldKey}:setup`} label="Run setup" fold>
          <Card kind="rows">
            <AutomationRunSetup
              automation={automation}
              form={d.form}
              mutable={mutable}
              locked={Boolean(d.busy) || d.unsaved}
              sessions={sessions}
              spaceNames={spaceNames}
              permission={d.permission}
              permissionSaving={d.permissionSaving}
              draftMode={d.draftMode}
              onDraftMode={d.setDraftMode}
              onChangeMode={(next) => void d.changeMode(next)}
              onSave={(patch) => void d.persist(patch)}
              onReset={(setting) => void d.reset(setting)}
              onOpenChannel={onOpenChannel}
              onOpenTriggers={onOpenTrigger}
            />
          </Card>
        </Section>

        {automation?.kind === "user" && (
          <AutomationPermissions
            key={automation.task_id}
            taskId={automation.task_id}
            mutable={mutable && !d.busy && !d.unsaved}
            mode={d.permission ? (sessionApprovalMode(d.permission) ?? undefined) : undefined}
            spaceNames={spaceNames}
          />
        )}

        {automation && (
          <Section
            key={`${foldKey}:activity`}
            label="Activity"
            fold
            end={
              d.hiddenActivity > 0
                ? {
                    kind: "value",
                    node: (
                      <Button size="sm" onClick={d.showAllActivity}>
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
                  runs={d.runs}
                  runsError={d.runsError}
                  ledger={d.ledger}
                  onRetry={d.retryLedger}
                  summarize={(run) =>
                    runSummary(
                      run,
                      runChatSessionId(run) !== null &&
                        awaitingConnection.has(runChatSessionId(run) ?? "")
                    )
                  }
                  onOpenRun={d.openRunDestination}
                  canOpenRunMenu={(run) =>
                    Boolean(onOpenRun || (runChatSessionId(run) && openRunChat))
                  }
                  onOpenRunMenu={d.openRunContextMenu}
                />
              </TabPanels>
            </Card>
          </Section>
        )}

        <AnimatePresence initial={false}>
          {d.mutationError && (
            <Callout key="mutation-error" tone="bad" title="Couldn’t update automation">
              {d.mutationError}
            </Callout>
          )}
        </AnimatePresence>
      </SurfaceBody>

      {seed.kind === "draft" && (
        <SurfaceFoot>
          <Button variant="quiet" onClick={onDiscardDraft} disabled={d.busy === "create"}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => void d.create()}
            disabled={!mutable || !d.valid || d.busy === "create"}
          >
            {d.busy === "create" ? "Creating" : "Create"}
          </Button>
        </SurfaceFoot>
      )}

      <ContextMenu
        state={d.runContextMenu}
        onClose={d.closeRunContextMenu}
        entries={d.runContextEntries}
        ariaLabel="Run actions"
      />
      <ContextMenu
        state={moreMenu}
        onClose={() => setMoreMenu(null)}
        entries={moreEntries}
        ariaLabel="More automation actions"
      />
      <AutomationDeleteDialog
        open={d.deleteConfirmOpen}
        deleting={d.busy === "delete"}
        mutable={mutable}
        onCancel={() => d.setDeleteConfirmOpen(false)}
        onConfirm={() => void d.remove()}
      />
    </SurfacePage>
  );
}
