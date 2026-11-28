import { APP_DESTINATION } from "@arden-hq/protocol";
import { AUTOMATION_EVENT_LINK, type AutomationRunSkip } from "@arden-hq/protocol/automations";
import { MEMORY_DESTINATION } from "@arden-hq/protocol/common";
import { quoted } from "@arden-hq/std/count";
import { navigateToDestination } from "@/actions/navigation";
import type { AutomationRun } from "@/api/types";
import { WikiLinks } from "@/components/domain/WikiLinks";
import { ArrowUpRight } from "@/components/icons";
import { Stack, SurfaceBody, SurfaceHead } from "@/components/layout/Layout";
import { Button } from "@/components/ui/Button";
import { Markdown } from "@/components/ui/Markdown";
import { PeekSurface } from "@/components/workspace/PeekSurface";
import { WorkspaceResizeHandle } from "@/components/workspace/WorkspaceResizeHandle";
import {
  checkedBy,
  isRunWithEventStarted,
  RUN_STAMP_TODAY,
  runError,
  runResult,
  runStampParts,
  skippedEventTaskId,
  skippedEventWords
} from "@/features/automations/lib/automationRuns";
import { localWidth } from "@/hooks/useDragWidth";
import { useLocalModels } from "@/hooks/useModelReads";
import { useMutationState } from "@/hooks/useMutationState";
import { useRetainedWhile } from "@/hooks/useRetainedWhile";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { linksBridge } from "@/lib/desktop/bridge";
import { openTaskPeek } from "@/stores/tasks";
import "@/features/automations/components/automations-workspace.css";

export type RunPeek = { run: AutomationRun; runTitle: string };

const RESULT_PEEK_WIDTH = localWidth("arden.desktop.automations.resultPeekWidth", 420);
const documentRoot = () => document.documentElement;

function ranWhen(iso: string): string {
  const stamp = runStampParts(iso);
  return stamp.day === RUN_STAMP_TODAY ? `at ${stamp.time}` : `on ${stamp.day} at ${stamp.time}`;
}

function SkippedRunBody({
  skip,
  onRunWithEvent,
  onOpenRun,
  onOpenChat,
  onOpenPage
}: {
  skip: AutomationRunSkip;
  onRunWithEvent: () => Promise<void>;
  onOpenRun: (runId: number) => void;
  onOpenChat: (sessionId: string) => void;
  onOpenPage: (path: string) => void;
}) {
  const { busy, run } = useMutationState();
  const read = useLocalModels().state;
  const models = read.kind === LOAD_PHASE.ready ? read.value.models : [];
  const { subject, predicate } = skippedEventWords(skip.event);
  const rwe = skip.run_with_event;
  const link = skip.event.link;
  const taskId = skippedEventTaskId(link);

  let linkAction: { id: string; label: string; onClick: () => void } | null = null;
  if (link.kind === AUTOMATION_EVENT_LINK.chat)
    linkAction = { id: "chat", label: "Open chat", onClick: () => onOpenChat(link.session_id) };
  else if (link.kind === AUTOMATION_EVENT_LINK.memory_page)
    linkAction = { id: "page", label: "Open page", onClick: () => onOpenPage(link.path) };
  else if (taskId !== undefined)
    linkAction = { id: "task", label: "Open Task", onClick: () => openTaskPeek(taskId) };
  else if (link.kind === AUTOMATION_EVENT_LINK.connection_item_with_page)
    linkAction = {
      id: "item",
      label: "Open item",
      onClick: () => void linksBridge().openExternal(link.url)
    };

  return (
    <Stack gap="lg">
      <div className="md typeset typeset-notes typeset-compact">
        <p>
          <strong>{subject}</strong> {predicate}. It did not match <strong>Run only if</strong>
          {skip.asked.length === 0 ? "." : ` ${skip.asked.map((s) => quoted(s)).join(" or ")}.`}
        </p>
        <p className="text-muted">Checked by {checkedBy(skip.backend, models)}.</p>
        {(rwe.kind === "queued" || rwe.kind === "started") && (
          <p>You ran it with this event {ranWhen(rwe.at)}.</p>
        )}
        {rwe.kind === "cancelled" && (
          <p>Your run with this event was cancelled {ranWhen(rwe.at)}, before it started.</p>
        )}
      </div>
      <Stack row>
        {(rwe.kind === "not_asked" || rwe.kind === "cancelled") && (
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => void run(onRunWithEvent)}
          >
            Run with this event
          </Button>
        )}
        {rwe.kind === "started" && (
          <Button
            size="sm"
            variant="secondary"
            trailingIcon={ArrowUpRight}
            onClick={() => onOpenRun(rwe.run_id)}
          >
            Open run
          </Button>
        )}
        {linkAction && (
          <Button
            key={linkAction.id}
            size="sm"
            variant="quiet"
            trailingIcon={ArrowUpRight}
            onClick={linkAction.onClick}
          >
            {linkAction.label}
          </Button>
        )}
      </Stack>
    </Stack>
  );
}

export function AutomationRunPeek({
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
}): React.JSX.Element | null {
  const visibleView = useRetainedWhile(view !== null, view);
  if (!visibleView) return null;
  const fresh = latestRuns?.find((r) => r.id === visibleView.run.id);
  const run =
    fresh?.status === "skipped" && isRunWithEventStarted(fresh.skip) ? fresh : visibleView.run;
  const skip = run.status === "skipped" ? run.skip : null;
  const title = `${skip === null ? "" : "Skipped, "}${visibleView.runTitle}`;
  const content =
    run.status === "failed"
      ? `## Run failed\n\n${runError(run) ?? "No error was recorded."}`
      : (runResult(run) ?? "_This run completed without output._");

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
            <Markdown content={content} className="typeset-compact" />
          </WikiLinks>
        ) : (
          <SkippedRunBody
            skip={skip}
            onRunWithEvent={() => onRunWithEvent(run)}
            onOpenRun={(runId) => onOpenRun(run.task_id, runId)}
            onOpenChat={onOpenChat}
            onOpenPage={(path) =>
              void navigateToDestination({
                kind: APP_DESTINATION.memory,
                target: { kind: MEMORY_DESTINATION.page, path }
              })
            }
          />
        )}
      </SurfaceBody>
    </PeekSurface>
  );
}
