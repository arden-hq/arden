import { APPROVAL_PREVIEW } from "@arden-hq/protocol/chat";
import {
  presentationBody,
  presentationText,
  runApprovalConnection,
  runApprovalPresentation,
  runApprovalText
} from "@/domain/approval/approvalFields";
import { Button } from "@/components/ui/Button";
import { useMutationState } from "@/hooks/useMutationState";
import { AnimatePresence } from "motion/react";
import { RUN_APPROVAL_KIND } from "@/lib/protocolValues/runs";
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
import { iconKeyForToolName } from "@arden-hq/protocol/views";
import { useToolTitle } from "@/hooks/useToolTitle";
import { approvalHeadline } from "@/domain/approval/approvalVerbs";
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
  const toolLabel = useToolTitle(approval.tool_name);
  const resolve = (item: RunApproval, decision: RunApprovalDecision) =>
    resolveRunApproval(item, decision);
  const snapshot = runApprovalConnection(approval);
  const presentation = runApprovalPresentation(approval);
  if (snapshot !== null) {
    const connection = pendingConnectionFromSnapshot(snapshot);
    return (
      <div className="task-peek__approval">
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
  const what = approvalHeadline({
    verifiesOutcome: approval.kind === RUN_APPROVAL_KIND.toolOutcome,
    fileChange: null,
    title:
      presentation?.title ??
      (approval.preview.kind === APPROVAL_PREVIEW.preview ? approval.preview.text : undefined) ??
      runApprovalText(approval.description) ??
      null,
    toolLabel
  });
  const body = presentation ? (presentationBody(presentation.body) ?? null) : null;
  const actionable = mutable;

  return (
    <div className="task-peek__approval">
      <h3 className="task-peek__label">
        Approval <small>since {formatRelativePast(approval.at)}</small>
      </h3>
      <div className="task-peek__held">
        <StepGlyph iconKey={iconKeyForToolName(approval.tool_name)} errored={false} />
        <span className="task-peek__held-what">{what}</span>
        {body && <p className="task-peek__held-draft">{body}</p>}
        <div className="task-peek__decisions">
          <Button variant="quiet" size="sm" disabled={!actionable} onClick={openRun}>
            Open in chat
          </Button>
          <ApprovalWhy why={presentation && presentationText(presentation.why)} />
        </div>
        <AnimatePresence initial={false}>
          {error && (
            <Reveal key="error" className="task-peek__held-error">
              <InlineError>{error}</InlineError>
            </Reveal>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
