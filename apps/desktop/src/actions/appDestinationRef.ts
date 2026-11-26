import type { AppDestination } from "@/api/navigation";
import { type AppDestinationRef, APP_DESTINATION_REF_KIND } from "@/lib/navigation/appDestination";
import {
  AUTOMATION_DESTINATION,
  MEMORY_DESTINATION,
  SESSION_DESTINATION_TURN,
  SETTINGS_DESTINATION_TAB,
  type SessionDestinationTurn
} from "@/lib/protocolValues/misc";
import { sessionByRef } from "@/stores/session-sets";
import { automationsRemote } from "@/stores/server-lists";
import type { State } from "@/stores/types";

export function resolveAppDestinationRefIn(
  state: State,
  reference: AppDestinationRef
): AppDestination | undefined {
  switch (reference.kind) {
    case APP_DESTINATION_REF_KIND.home:
      return { kind: "home" };
    case APP_DESTINATION_REF_KIND.settings:
      return {
        kind: "settings",
        tab:
          reference.tab === undefined
            ? { kind: SETTINGS_DESTINATION_TAB.general }
            : { kind: SETTINGS_DESTINATION_TAB.tab, tab_id: reference.tab }
      };
    case APP_DESTINATION_REF_KIND.memory:
      return {
        kind: "memory",
        target:
          reference.path === undefined
            ? { kind: MEMORY_DESTINATION.index }
            : { kind: MEMORY_DESTINATION.page, path: reference.path }
      };
    case APP_DESTINATION_REF_KIND.session: {
      const turn: SessionDestinationTurn =
        reference.turn_id === undefined
          ? { kind: SESSION_DESTINATION_TURN.latest }
          : { kind: SESSION_DESTINATION_TURN.turn, turn_id: reference.turn_id };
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
      if (reference.automation_ref === undefined)
        return { kind: "automation", target: { kind: AUTOMATION_DESTINATION.list } };
      const automation = automationsRemote
        .get()
        ?.find((candidate) => candidate.automation_ref === reference.automation_ref);
      return automation === undefined
        ? undefined
        : {
            kind: "automation",
            target: { kind: AUTOMATION_DESTINATION.automation, task_id: automation.task_id }
          };
    }
    case APP_DESTINATION_REF_KIND.task:
      return { kind: "task", item_id: reference.item_id };
    case APP_DESTINATION_REF_KIND.taskFile:
      return { kind: "task", item_id: reference.item_id, file: reference.attachment_id };
    case APP_DESTINATION_REF_KIND.space:
      return Object.hasOwn(state.spaces.recordsById, reference.space_id)
        ? { kind: "space", space_id: reference.space_id }
        : undefined;
  }
}

export function appDestinationRefResolvesIn(state: State, reference: AppDestinationRef): boolean {
  return resolveAppDestinationRefIn(state, reference) !== undefined;
}
