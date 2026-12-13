import {
  presentationBody,
  runApprovalConnection,
  runApprovalPresentation
} from "@/domain/approval/approvalFields";
import { approvalFromRun } from "@/domain/approval/approvalSnapshot";
import { Button } from "@/components/ui/Button";
import { useMutationState } from "@/hooks/useMutationState";
import { AnimatePresence } from "motion/react";
import type { RunApproval } from "@arden-hq/protocol/runs";
import {
  openRunApproval,
  resolveRunApproval,
  type RunApprovalDecision
} from "@/actions/run-approvals";
import { ApprovalDecisionRow } from "@/components/domain/ApprovalDecisionRow";
import { StepGlyph } from "@/components/domain/ActivityRows";
import { CardHead } from "@/components/ui/CardParts";
import { ConnectionRequest } from "@/components/domain/ConnectionRequest";
import { Reveal } from "@/components/ui/Reveal";
import { iconKeyForToolName } from "@/domain/activity/callWords";
import {
  connectionTitle,
  pendingConnectionFromSnapshot
} from "@/domain/approval/connectionSnapshot";
import { closeTaskPeek, refreshTasks } from "@/stores/tasks";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { InlineError } from "@/components/ui/InlineError";
import type { ApprovalDecision } from "@/actions/approvals";

export function TaskApproval({
  approval,
  mutable
}: {
  approval: RunApproval;
  mutable: boolean;
}): React.JSX.Element {
  const { busy, error, fail: setError, run } = useMutationState();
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
      .catch((cause: unknown) =>
        setError(
          `Couldn’t open this run. ${reportActionFailure("open approval run", cause, {
            refused: "Refresh to see where it stands."
          })}`
        )
      );
  };
  const decide = (decision: ApprovalDecision) => {
    void run(
      async () => {
        await resolve(approval, decision);
        await refreshTasks({ runSessionId: approval.session_id });
      },
      (cause) =>
        `Couldn’t save your decision. ${reportActionFailure("resolve Task approval", cause, {
          refused: "Refresh to see where it stands."
        })}`
    );
  };

  const what = approval.actions.headline;
  const body = presentation ? (presentationBody(presentation.body) ?? null) : null;
  const approvalState = approvalFromRun(approval);
  const reviewInChat = approval.actions.editable || approval.actions.detail.kind === "mail";

  return (
    <div className="task-peek__approval min-w-0 grid gap-2.5">
      <div className="flex items-start gap-2 min-w-0 [&>svg]:mt-0.5 [&>svg]:flex-none [&>svg]:text-muted">
        <StepGlyph iconKey={iconKeyForToolName(approval.tool_name)} errored={false} />
        <span className="min-w-0 text-ink type-control [text-wrap:pretty] [overflow-wrap:anywhere]">
          {what}
        </span>
      </div>
      {body && (
        <p className="min-w-0 m-0 px-3 py-2 rounded-tag bg-[var(--card)] shadow-[inset_0_0_0_1px_var(--line)] text-ink-soft text-label leading-[var(--leading-reading)] line-clamp-3 [overflow-wrap:anywhere]">
          {body}
        </p>
      )}
      {reviewInChat ? (
        <div className="flex items-center gap-2">
          <Button size="sm" variant="primary" disabled={!mutable || busy} onClick={openRun}>
            Review in chat
          </Button>
        </div>
      ) : (
        <ApprovalDecisionRow
          approval={approvalState}
          disabled={!mutable || busy}
          onDecision={decide}
        >
          <Button size="sm" variant="ghost" disabled={!mutable || busy} onClick={openRun}>
            View in chat
          </Button>
        </ApprovalDecisionRow>
      )}
      <AnimatePresence initial={false}>
        {error && (
          <Reveal key="error" className="min-w-0 m-0 text-bad type-meta">
            <InlineError>{error}</InlineError>
          </Reveal>
        )}
      </AnimatePresence>
    </div>
  );
}
