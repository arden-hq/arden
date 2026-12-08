import type { AppDestination } from "@/api/navigation";
import type { SpaceTask } from "@/api/spaces";
import type { Space } from "@/api/types";
import { spaceRecordIn } from "@/actions/linkRecords";
import {
  type AppDestinationRef,
  APP_DESTINATION_REF_KIND,
  settingsTargetMeta,
  type TaskTarget
} from "@/lib/navigation/appDestination";
import { sessionByRef } from "@/stores/session-sets";
import { automationsRemote } from "@/stores/server-lists";
import type { State } from "@/stores/types";

type SessionDestinationTurn = Extract<AppDestination, { kind: "session" }>["turn"];

export function resolveAppDestinationRefIn(
  state: State,
  reference: AppDestinationRef,
  task: SpaceTask | undefined
): AppDestination | undefined {
  switch (reference.kind) {
    case APP_DESTINATION_REF_KIND.home:
      return { kind: "home" };
    case APP_DESTINATION_REF_KIND.settings:
      if ("target" in reference) {
        const meta = settingsTargetMeta(reference.target);
        return {
          kind: "settings",
          tab: { kind: "target", tab_id: meta.tab, target_id: meta.id }
        };
      }
      return {
        kind: "settings",
        tab: reference.tab == null ? { kind: "general" } : { kind: "tab", tab_id: reference.tab }
      };
    case APP_DESTINATION_REF_KIND.memory:
      return {
        kind: "memory",
        target: reference.path == null ? { kind: "index" } : { kind: "page", path: reference.path }
      };
    case APP_DESTINATION_REF_KIND.session: {
      const turn: SessionDestinationTurn =
        !("turn_id" in reference) || reference.turn_id === null
          ? { kind: "latest" }
          : { kind: "turn", turn_id: reference.turn_id };
      const session = sessionByRef(state.sessions, reference.session_ref);
      if (session !== undefined) return { kind: "session", session_id: session.session_id, turn };

      const agentSessionId = Object.values(state.backgroundAgents.rows).find(
        (agent) => agent.agentRef === reference.session_ref
      )?.childSessionId;
      return agentSessionId === undefined
        ? undefined
        : { kind: "session", session_id: agentSessionId, turn };
    }
    case APP_DESTINATION_REF_KIND.automation: {
      if (reference.automation_ref == null) return { kind: "automation", target: { kind: "list" } };
      const automation = automationsRemote
        .get()
        ?.find((candidate) => candidate.automation_ref === reference.automation_ref);
      return automation === undefined
        ? undefined
        : {
            kind: "automation",
            target: { kind: "automation", task_id: automation.task_id }
          };
    }
    case APP_DESTINATION_REF_KIND.task:
      return taskDestinationOf(reference, task?.item_id);
    case APP_DESTINATION_REF_KIND.taskFile:
      return taskDestinationOf(reference, task?.item_id, reference.attachment_id);
    case APP_DESTINATION_REF_KIND.space:
      return spaceDestinationOf(spaceRecordIn(state, reference));
  }
}

export function spaceDestinationOf(space: Space | undefined): AppDestination | undefined {
  return space === undefined ? undefined : { kind: "space", space_id: space.space_id };
}

export function taskDestinationOf(
  target: TaskTarget,
  foundItemId: string | undefined,
  file?: number
): AppDestination | undefined {
  const item_id = "item_id" in target ? target.item_id : foundItemId;
  if (item_id === undefined) return undefined;
  return file === undefined ? { kind: "task", item_id } : { kind: "task", item_id, file };
}

export function refNeedsLookup(reference: AppDestinationRef): boolean {
  if (reference.kind === APP_DESTINATION_REF_KIND.space) return "space_ref" in reference;
  if (
    reference.kind === APP_DESTINATION_REF_KIND.task ||
    reference.kind === APP_DESTINATION_REF_KIND.taskFile
  )
    return "task_ref" in reference;
  return false;
}

export function appDestinationRefResolvesIn(
  state: State,
  reference: AppDestinationRef,
  task: SpaceTask | undefined
): boolean {
  return resolveAppDestinationRefIn(state, reference, task) !== undefined;
}
