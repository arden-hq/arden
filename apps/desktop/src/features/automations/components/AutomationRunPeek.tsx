import { RUN_STATUS } from "@/domain/automation/automationKinds";
import { SurfaceBody, SurfaceHead } from "@/components/layout/Layout";
import { SkippedRunPeekBody } from "@/features/automations/components/SkippedRunPeek";
import { APP_DESTINATION } from "@arden-hq/protocol";
import { MEMORY_DESTINATION } from "@arden-hq/protocol/common";
import { navigateToDestination } from "@/actions/navigation";
import type { AutomationRun } from "@/api/types";
import { runError, runResult } from "@/features/automations/lib/runFacts";
import { isRunWithEventStarted } from "@/features/automations/lib/skippedRuns";
import { Markdown } from "@/components/ui/Markdown";
import { WikiLinks } from "@/components/domain/WikiLinks";
import { WorkspaceResizeHandle } from "@/components/workspace/WorkspaceResizeHandle";
import { localWidth } from "@/hooks/useDragWidth";
import { useRetainedWhile } from "@/hooks/useRetainedWhile";
import { PeekSurface } from "@/components/workspace/PeekSurface";

export type RunPeek = { run: AutomationRun; runTitle: string };

const RUN_FAILED: Record<AutomationRun["status"], boolean> = {
  running: false,
  skipped: false,
  completed: false,
  blocked: false,
  failed: true,
  cancelled: false,
  interrupted: false
};

const RESULT_PEEK_WIDTH = localWidth("arden.desktop.automations.resultPeekWidth", 420);
const documentRoot = () => document.documentElement;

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
  const fresh = latestRuns?.find((run) => run.id === visibleView.run.id);
  const run =
    fresh?.status === RUN_STATUS.skipped && isRunWithEventStarted(fresh.skip)
      ? fresh
      : visibleView.run;
  const skip = run.status === RUN_STATUS.skipped ? run.skip : null;
  const title = `${skip === null ? "" : "Skipped, "}${visibleView.runTitle}`;

  const content = RUN_FAILED[run.status]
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
          <SkippedRunPeekBody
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
