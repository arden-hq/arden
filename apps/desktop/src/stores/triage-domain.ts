import { runIsActive, SESSION_TRIAGE_STATE } from "@arden-hq/protocol/sessions";
import { isMainChat } from "@/domain/chat/sessionPresentation";
import type { SessionListItem } from "@/api/types";

export type TriageSuggestion =
  | {
      readonly kind: "move";
      readonly spaceId: string;
      readonly title: string;
      readonly rationale: string;
    }
  | { readonly kind: "create"; readonly title: string; readonly rationale: string };

export interface TriageFiling {
  readonly spaceId: string;
  readonly title: string;
  readonly created: boolean;
}

export interface TriageDomainState {
  readonly filing: ReadonlySet<string>;
  readonly filedBySession: Readonly<Record<string, TriageFiling>>;
}

export function createTriageDomainState(): TriageDomainState {
  return { filing: new Set(), filedBySession: {} };
}

export function triageSuggestion(
  session: SessionListItem,
  mainId: string | null
): TriageSuggestion | undefined {
  if (
    session.triage.kind === SESSION_TRIAGE_STATE.none ||
    !isMainChat(session, mainId) ||
    runIsActive(session.run)
  )
    return undefined;
  const triage = session.triage.decision;
  switch (triage.decision) {
    case "move":
      return {
        kind: "move",
        spaceId: triage.target.space_id,
        title: triage.target.title,
        rationale: triage.rationale
      };
    case "create":
      return { kind: "create", title: triage.new_title, rationale: triage.rationale };
    case "none":
    case "moved":
      return undefined;
  }
}

export function reduceTriageFiling(
  state: TriageDomainState,
  sessionId: string,
  filing: boolean
): TriageDomainState {
  const next = new Set(state.filing);
  if (filing) next.add(sessionId);
  else next.delete(sessionId);
  return { ...state, filing: next };
}

export function reduceTriageFiled(
  state: TriageDomainState,
  sessionId: string,
  filed: TriageFiling | undefined
): TriageDomainState {
  const { [sessionId]: _previous, ...rest } = state.filedBySession;
  return { ...state, filedBySession: filed === undefined ? rest : { ...rest, [sessionId]: filed } };
}
