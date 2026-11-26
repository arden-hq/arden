import { runApprovalConnection } from "@/domain/approval/approvalFields";
import { RUN_QUESTION_STATUS } from "@/lib/protocolValues/runs";
import type { ValueTable } from "@/lib/valueTable";
import type { SpaceWorkPage } from "@arden-hq/protocol/spaces/work";
import type { TaskProposal } from "@arden-hq/protocol/proposals";
import { useShallow } from "zustand/react/shallow";
import type { DrawnQuestion } from "@/lib/navigation/chatLanding";
import { useChatApprovals } from "./chatApprovals";
import type { ChatApproval } from "./chatApprovals";
import { approvalsDestinedHere, useChatWork } from "./chatQuestionHooks";

type TaskRunApproval = SpaceWorkPage["approvals"][number];
export type DockPage =
  | { readonly kind: "approval"; readonly key: string; readonly approval: ChatApproval }
  | { readonly kind: "task-connection"; readonly key: string; readonly approval: TaskRunApproval }
  | { readonly kind: "question"; readonly key: string; readonly item: DrawnQuestion }
  | {
      readonly kind: "offer";
      readonly key: string;
      readonly proposal: TaskProposal;
      readonly state: "offered" | "starting";
    }
  | { readonly kind: "replies"; readonly key: string; readonly messageId: string };

export const DOCK_PAGE_KIND: ValueTable<DockPage["kind"]> = {
  approval: "approval",
  offer: "offer",
  question: "question",
  taskConnection: "task-connection",
  replies: "replies"
};

const NO_OPEN: readonly DrawnQuestion[] = [];
const NO_TASK_APPROVALS: readonly TaskRunApproval[] = [];

export function useWaitingPages(): DockPage[] {
  const open = useChatWork(
    useShallow((work) =>
      work === null
        ? NO_OPEN
        : work.drawn.filter((item) => item.question.status === RUN_QUESTION_STATUS.open)
    )
  );
  const taskConnections = useTaskConnections();
  const approvals = useChatApprovals();
  return [
    ...approvals.map((approval): DockPage => ({
      kind: "approval",
      key: `approval:${approval.runId}:${approval.toolId}`,
      approval
    })),
    ...taskConnections.map((approval): DockPage => ({
      kind: "task-connection",
      key: `task-connection:${approval.run_id}:${approval.tool_call_id}`,
      approval
    })),
    ...open.map((item): DockPage => ({ kind: "question", key: item.question.question_id, item }))
  ];
}

export function useTaskConnections(): readonly TaskRunApproval[] {
  return useChatWork(
    useShallow((work) =>
      work === null
        ? NO_TASK_APPROVALS
        : approvalsDestinedHere(work.sessionId, work.page?.approvals ?? NO_TASK_APPROVALS).filter(
            (approval) => runApprovalConnection(approval) !== null
          )
    )
  );
}
