import {
  presentationBody,
  presentationText,
  runApprovalConnection,
  runApprovalPresentation
} from "@/domain/approval/approvalFields";
import { Button } from "@/components/ui/Button";
import { useMutationState } from "@/hooks/useMutationState";
import { AnimatePresence } from "motion/react";
import type { RunApproval } from "@arden-hq/protocol/runs";
import {
  openRunApproval,
  resolveRunApproval,
  type RunApprovalDecision
} from "@/actions/run-approvals";
import { ApprovalWhy } from "@/components/domain/ApprovalWhy";
import { StepGlyph } from "@/components/domain/ActivityRows";
import { CardHead } from "@/components/ui/CardParts";
import { ConnectionRequest } from "@/components/domain/ConnectionRequest";
import { Reveal } from "@/components/ui/Reveal";
import { iconKeyForToolName } from "@/domain/activity/callWords";
import {
  connectionTitle,
  pendingConnectionFromSnapshot
} from "@/domain/approval/connectionSnapshot";
import { formatRelativePast } from "@/lib/format/format";
import { closeTaskPeek } from "@/stores/tasks";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { InlineError } from "@/components/ui/InlineError";

export function TaskApproval({
  approval,
  mutable
}: {
  approval: RunApproval;
  mutable: boolean;
}): React.JSX.Element {
  const { error, fail: setError } = useMutationState();
  const resolve = (item: RunApproval, decision: RunApprovalDecision) =>
    resolveRunApproval(item, decision);
  const snapshot = runApprovalConnection(approval);
  const presentation = runApprovalPresentation(approval);
  if (snapshot !== null) {
    const connection = pendingConnectionFromSnapshot(snapshot);
    return (
      <div className="task-peek__approval min-w-0">
        <ConnectionRequest
          connection={connection}
          mutable={mutable}
          onResolve={(approved) =>
            resolve(approval, approved ? "check_connection" : "decline_connection")
          }
        >
          <CardHead title={<h3>{connectionTitle(connection)}</h3>} />
        </ConnectionRequest>
      </div>
    );
  }

  const openRun = () => {
    setError(null);
    void openRunApproval(approval)
      .then(closeTaskPeek)
      .catch((error: unknown) =>
        setError(
          `Couldn’t open this run. ${reportActionFailure("open approval run", error, {
            refused: "Refresh to see where it stands."
          })}`
        )
      );
  };
  const what = approval.actions.headline;
  const body = presentation ? (presentationBody(presentation.body) ?? null) : null;
  const actionable = mutable;

  return (
    <div className="task-peek__approval min-w-0">
      <h3 className="flex items-baseline gap-1 mt-0 mb-1.5 text-muted text-[length:var(--text-metadata)] font-medium leading-[var(--leading-metadata)] [&_small]:text-[length:var(--text-metadata)] [&_small]:font-normal">
        Approval <small>since {formatRelativePast(approval.at)}</small>
      </h3>
      <div className="grid grid-cols-[1rem_minmax(0,1fr)] gap-y-2 gap-x-2.5 items-start min-w-0 [&>svg]:mt-0.5 [&>svg]:text-muted">
        <StepGlyph iconKey={iconKeyForToolName(approval.tool_name)} errored={false} />
        <span className="text-ink [font:var(--type-control)] [text-wrap:pretty] [overflow-wrap:anywhere]">
          {what}
        </span>
        {body && (
          <p className="col-start-2 min-w-0 mt-0.5 mb-0 text-ink-soft line-clamp-2 [overflow-wrap:anywhere]">
            {body}
          </p>
        )}
        <div className="col-start-2 flex items-center gap-2 min-w-0 mt-2">
          <Button variant="quiet" size="sm" disabled={!actionable} onClick={openRun}>
            Open in chat
          </Button>
          <ApprovalWhy why={presentation && presentationText(presentation.why)} />
        </div>
        <AnimatePresence initial={false}>
          {error && (
            <Reveal
              key="error"
              className="col-start-2 min-w-0 mt-1.5 mb-0 text-bad [font:var(--type-meta)]"
            >
              <InlineError>{error}</InlineError>
            </Reveal>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
