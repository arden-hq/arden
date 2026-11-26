import { nameText } from "@arden-hq/protocol/sessions";
import type { SessionUpdatedEvent } from "@arden-hq/protocol";
import type { State } from "@/stores/types";

export function reduceSessionRenamed(
  state: Pick<State, "sessions">,
  event: Pick<SessionUpdatedEvent, "session_id" | "name">
): Partial<Pick<State, "sessions">> {
  const index = state.sessions.findIndex((session) => session.session_id === event.session_id);
  const row = state.sessions[index];
  const name = event.name;
  if (row === undefined || nameText(row.name) === nameText(name)) return {};
  return { sessions: state.sessions.with(index, { ...row, name }) };
}
