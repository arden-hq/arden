import { TaskNoteBody } from "@/components/layout/TaskNote";
import { Card } from "@/components/layout/Layout";
import type { Ref } from "react";
import { APPROVAL_CARD, previewMarkup } from "@arden-hq/protocol/chat";
import type {
  SpaceTask,
  SpaceWorkPage,
  SpaceTaskAttachment,
  SpaceTaskResult
} from "@arden-hq/protocol/spaces/work";
import { GooglePermissionIssues } from "@/components/domain/GooglePermissionIssues";
import { TaskApproval } from "@/components/domain/TaskApproval";
import { TaskResultContent } from "@/components/domain/TaskResultContent";
import { WikiLinks } from "@/components/domain/WikiLinks";
import { Section } from "@/components/layout/Layout";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import { Markdown } from "@/components/ui/Markdown";
import { MoreRow } from "@/components/ui/PanelRows";
import { WORK_STATE, type WorkState } from "@/domain/work/workState";
import { SPACE_TASK_STATUS } from "@/lib/protocolValues/spaces";
import { DatedEntries } from "@/components/layout/DatedEntries";
import { TaskEvidence, type TaskEvidenceHandle } from "./TaskEvidence";
import { TaskMoveChat } from "./TaskMoveChat";
import { taskLatestUpdate } from "./TaskPeekSections";
import { stopReasonOf } from "./taskPeekText";

type HistoryEntries = React.ComponentProps<typeof DatedEntries>["entries"];

export function TaskPeekUpdates({
  item,
  state,
  stoppedRunWords,
  latest,
  record,
  result,
  approvals,
  attachments,
  mutable,
  saidSomething,
  copied,
  onCopy,
  evidence,
  recent,
  earlier,
  choosingChat,
  closeMove
}: {
  item: SpaceTask;
  state: WorkState;
  stoppedRunWords: string | null;
  latest: { text: string; at: string } | null;
  record: { text: string; at: string } | null;
  result: SpaceTaskResult | undefined;
  approvals: SpaceWorkPage["approvals"];
  attachments: readonly SpaceTaskAttachment[];
  mutable: boolean;
  saidSomething: boolean;
  copied: boolean;
  onCopy: (text: string) => void;
  evidence: Ref<TaskEvidenceHandle>;
  recent: HistoryEntries;
  earlier: { hidden: number; unfold: () => void };
  choosingChat: boolean;
  closeMove: () => void;
}): React.JSX.Element {
  const stopReason = stopReasonOf(item);
  return (
    <>
      {state === WORK_STATE.onHold && (
        <p className="task-peek__muted">On hold. Arden won’t check again until you resume it.</p>
      )}
      {state === WORK_STATE.stopped && stopReason && (
        <p className="task-peek__muted">
          <InlineMarkup text={previewMarkup(stopReason) ?? stopReason} />
        </p>
      )}
      {state === WORK_STATE.stopped && stoppedRunWords && (
        <div className="task-peek__muted">
          <WikiLinks>
            <Markdown content={stoppedRunWords} className="typeset-compact" />
          </WikiLinks>
        </div>
      )}
      {latest !== null || approvals.length > 0 ? (
        <section className="task-peek__result" data-hangs="">
          <Card>
            {latest !== null &&
              taskLatestUpdate({
                title: item.status === SPACE_TASK_STATUS.done ? "Result" : "Latest update",
                at: latest.at,
                copied,
                onCopy: () => onCopy(latest.text),
                body:
                  record !== null ? (
                    <TaskNoteBody kind="update">
                      <WikiLinks>
                        <Markdown content={record.text} className="typeset-compact" />
                      </WikiLinks>
                    </TaskNoteBody>
                  ) : (
                    result && <TaskResultContent result={result} surface="peek" />
                  )
              })}
            <GooglePermissionIssues
              approvals={approvals.map((approval) => ({
                toolName: approval.tool_name,
                presentation:
                  approval.card.kind === APPROVAL_CARD.presented ? approval.card.presentation : null
              }))}
              mutable={mutable}
            />
            {approvals.map((approval) => (
              <TaskApproval
                key={JSON.stringify([approval.run_id, approval.tool_call_id])}
                approval={approval}
                mutable={mutable}
              />
            ))}
          </Card>
        </section>
      ) : (
        !saidSomething && <p className="task-peek__muted">No updates yet.</p>
      )}
      <TaskEvidence ref={evidence} task={item} attachments={attachments} mutable={mutable} />
      <Section label="Earlier" fold>
        <DatedEntries label="Task history" entries={recent} />
        {earlier.hidden > 0 && <MoreRow hidden={earlier.hidden} onShow={earlier.unfold} />}
      </Section>
      <TaskMoveChat task={item} mutable={mutable} choosing={choosingChat} onClose={closeMove} />
    </>
  );
}
