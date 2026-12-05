import { useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import type { Automation } from "@arden-hq/protocol/automations";
import type { TaskProposal } from "@arden-hq/protocol/proposals";
import {
  RUN_QUESTION_STATUS,
  RUN_TASK_BINDING,
  type RunApprovalWork
} from "@arden-hq/protocol/runs";
import type { SpaceWorkPage } from "@arden-hq/protocol/spaces/work";
import {
  APPROVAL_DECISION,
  respondToApproval,
  respondToApprovalForSpace,
  standingGrantOf,
  type ApprovalDecision
} from "@/actions/approvals";
import { listGoogleAccounts } from "@/api/google";
import { runApprovalConnection } from "@/domain/approval/approvalFields";
import { taskTitle } from "@/domain/task/title";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import type { AppDestinationRef } from "@/lib/navigation/appDestination";
import type { DrawnQuestion } from "@/lib/navigation/chatLanding";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useEventListener } from "@/lib/react/useEventListener";
import { useStore, type ApprovalState } from "@/stores";
import { approvalsAwaitingDecision } from "@/stores/decision-receipts";
import { automationsRemote } from "@/stores/server-lists";
import { useTaskStore } from "@/stores/tasks";
import { approvalsDestinedHere, useChatWork } from "./chatQuestionHooks";

interface ApprovalSource {
  readonly name: string;
  readonly destination?: AppDestinationRef | undefined;
}

export interface ChatApproval extends ApprovalState {
  readonly from?: ApprovalSource | undefined;
}

export type ApprovalDismiss = (
  reason: "approve" | "reject",
  run: () => void | Promise<void>
) => void;

export function dismissApprovalDecision(
  approval: ApprovalState,
  decision: ApprovalDecision,
  onDismissWith: ApprovalDismiss
): void {
  onDismissWith(decision === APPROVAL_DECISION.reject ? "reject" : "approve", () =>
    decision === APPROVAL_DECISION.allowForSpace
      ? respondToApprovalForSpace(approval.toolId, approval.runId ?? undefined)
      : respondToApproval(
          approval.toolId,
          decision !== APPROVAL_DECISION.reject,
          "",
          standingGrantOf(decision),
          approval.runId
        )
  );
}

export function dismissApprovalOutcome(
  approval: ApprovalState,
  approved: boolean,
  onDismissWith: ApprovalDismiss
): void {
  onDismissWith(approved ? "approve" : "reject", () =>
    respondToApproval(approval.toolId, approved, "", "none", approval.runId)
  );
}

const NO_TASKS: readonly {
  readonly item_id: string;
  readonly task_ref: string;
  readonly text: string;
}[] = [];
const NO_OPEN: readonly DrawnQuestion[] = [];
type TaskRunApproval = SpaceWorkPage["approvals"][number];
const NO_TASK_APPROVALS: readonly TaskRunApproval[] = [];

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

export function useChatApprovals(): readonly ChatApproval[] {
  const held = useStore((s) => s.pendingApprovals);
  const receipts = useStore((s) => s.decisionReceipts);
  const pending = useMemo(() => approvalsAwaitingDecision(held, receipts), [held, receipts]);
  const focused = useStore((s) => s.focusedApproval);
  const sessionId = useStore((s) => s.currentSessionId);
  const agents = useStore((s) => s.backgroundAgents.rows);
  const automations = automationsRemote.useValue();
  const taskNames = useChatWork(useShallow((work) => work?.page?.items ?? NO_TASKS));
  return useMemo(() => {
    const named = pending.map((approval): ChatApproval => {
      if (!approval.sessionId || approval.sessionId === sessionId) return approval;
      if (approval.work !== undefined) {
        const work = workSource(approval.work ?? undefined, automations, taskNames);
        return work === undefined ? approval : { ...approval, from: work };
      }
      const agent = Object.values(agents).find((row) => row.childSessionId === approval.sessionId);
      if (agent === undefined) return approval;
      return {
        ...approval,
        from: {
          name: agent.command,
          destination:
            agent.agentRef === null ? undefined : { kind: "session", session_ref: agent.agentRef }
        }
      };
    });
    const index =
      focused === null
        ? -1
        : named.findIndex((a) => a.runId === focused.runId && a.toolId === focused.toolId);
    if (index > 0)
      return [
        ...named.slice(index, index + 1),
        ...named.slice(0, index),
        ...named.slice(index + 1)
      ];
    return named.every((a, i) => a === pending[i]) ? pending : named;
  }, [pending, focused, sessionId, agents, automations, taskNames]);
}

function workSource(
  work: RunApprovalWork | undefined,
  automations: readonly Automation[] | null,
  tasks: readonly {
    readonly item_id: string;
    readonly task_ref: string;
    readonly text: string;
  }[]
): ApprovalSource | undefined {
  switch (work?.kind) {
    case undefined:
      return undefined;
    case "task": {
      const task = tasks.find((item) => item.item_id === work.item_id);
      const name = taskTitle(task?.text ?? "");
      return task === undefined || name === ""
        ? undefined
        : { name, destination: { kind: "task", task_ref: task.task_ref } };
    }
    case "automation": {
      const automation = automations?.find((row) => row.task_id === work.automation_id);
      return automation === undefined
        ? undefined
        : {
            name: automation.name,
            destination: { kind: "automation", automation_ref: automation.automation_ref }
          };
    }
  }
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

export function useWaitingPages(): DockPage[] {
  const shownInPeek = useTaskStore((state) => state.peekShowingRequestsFor);
  const open = useChatWork(
    useShallow((work) =>
      work === null
        ? NO_OPEN
        : work.drawn.filter((item) => item.question.status === RUN_QUESTION_STATUS.open)
    )
  );
  const taskConnections = useTaskConnections();
  const approvals = useChatApprovals();
  const visibleApprovals =
    shownInPeek === null
      ? approvals
      : approvals.filter(
          (approval) =>
            !(
              !approval.actions.editable &&
              approval.work?.kind === "task" &&
              approval.work.item_id === shownInPeek
            )
        );
  const visibleConnections =
    shownInPeek === null
      ? taskConnections
      : taskConnections.filter((approval) => approval.item_id !== shownInPeek);
  const visibleQuestions =
    shownInPeek === null
      ? open
      : open.filter(
          (item) =>
            !(
              item.question.context.task.kind === RUN_TASK_BINDING.task &&
              item.question.context.task.item_id === shownInPeek
            )
        );
  return [
    ...visibleApprovals.map((approval): DockPage => ({
      kind: "approval",
      key: `approval:${approval.runId}:${approval.toolId}`,
      approval
    })),
    ...visibleConnections.map((approval): DockPage => ({
      kind: "task-connection",
      key: `task-connection:${approval.run_id}:${approval.tool_call_id}`,
      approval
    })),
    ...visibleQuestions.map((item): DockPage => ({
      kind: "question",
      key: item.question.question_id,
      item
    }))
  ];
}

export function useGoogleAccountCount(wanted: boolean): number | null {
  const [count, setCount] = useState<number | null>(null);
  const [round, setRound] = useState(0);
  if (useDepsChanged([wanted])) setCount(null);
  useAsyncWork(
    (signal) => {
      if (!wanted) return;
      return listGoogleAccounts().then(
        (response) => {
          if (!signal.aborted) setCount(response.accounts.length);
        },
        () => {
          if (!signal.aborted) setCount(null);
        }
      );
    },
    [wanted, round]
  );
  useEventListener(
    window,
    "focus",
    () => {
      setCount(null);
      setRound((value) => value + 1);
    },
    { enabled: wanted }
  );
  return count;
}
