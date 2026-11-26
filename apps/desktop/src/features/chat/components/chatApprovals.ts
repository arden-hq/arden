import { RUN_APPROVAL_WORK_KIND } from "@/lib/protocolValues/runs";
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import type { RunApprovalWork } from "@arden-hq/protocol/runs";
import { taskTitle } from "@/domain/task/title";
import type { Automation } from "@arden-hq/protocol/automations";
import type { AppDestinationRef } from "@/lib/navigation/appDestination";
import { useStore, type ApprovalState } from "@/stores";
import { automationsRemote } from "@/stores/server-lists";
import { useChatWork } from "./chatQuestionHooks";

interface ApprovalSource {
  readonly name: string;
  readonly destination?: AppDestinationRef | undefined;
}

export interface ChatApproval extends ApprovalState {
  readonly from?: ApprovalSource | undefined;
}

const NO_TASKS: readonly { readonly item_id: string; readonly text: string }[] = [];

export function useChatApprovals(): readonly ChatApproval[] {
  const pending = useStore((s) => s.pendingApprovals);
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
        : named.findIndex(
            (approval) => approval.runId === focused.runId && approval.toolId === focused.toolId
          );
    if (index > 0)
      return [
        ...named.slice(index, index + 1),
        ...named.slice(0, index),
        ...named.slice(index + 1)
      ];
    return named.every((approval, index) => approval === pending[index]) ? pending : named;
  }, [pending, focused, sessionId, agents, automations, taskNames]);
}

function workSource(
  work: RunApprovalWork | undefined,
  automations: readonly Automation[] | null,
  tasks: readonly { readonly item_id: string; readonly text: string }[]
): ApprovalSource | undefined {
  switch (work?.kind) {
    case undefined:
      return undefined;
    case RUN_APPROVAL_WORK_KIND.task: {
      const name = taskTitle(tasks.find((item) => item.item_id === work.item_id)?.text ?? "");
      return name === ""
        ? undefined
        : { name, destination: { kind: "task", item_id: work.item_id } };
    }
    case RUN_APPROVAL_WORK_KIND.automation: {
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
