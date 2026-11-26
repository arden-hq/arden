import { Button } from "@/components/ui/Button";
import { acceptTriage, closeTriageReceipt, dismissTriage, undoTriage } from "@/actions/triage";
import { selectSettledSession } from "@/stores/session-sets";
import { X } from "@/components/icons";
import { SpaceName } from "@/components/domain/space-mark/SpaceName";
import { Collapse } from "@/components/ui/Collapse";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import { triageSuggestion, TRIAGE_SUGGESTION_KIND } from "@/stores/triage-domain";
import { selectMainSpaceId } from "@/stores/session-space";

export function TriageChip(): React.JSX.Element {
  const sessionId = useStore((state) => state.currentSessionId);
  const filed = useStore((state) =>
    state.currentSessionId ? state.triage.filedBySession[state.currentSessionId] : undefined
  );
  const session = useStore((state) => selectSettledSession(state));
  const mainId = useStore(selectMainSpaceId);
  const suggestion = session === undefined ? undefined : triageSuggestion(session, mainId);
  const show = sessionId !== null && (filed !== undefined || suggestion !== undefined);

  return (
    <Collapse open={show}>
      <div className="board-triage-chip flex justify-center pb-2">
        {sessionId !== null && (filed !== undefined || suggestion !== undefined) && (
          <div className="board-triage-chip__card inline-flex max-w-full items-center gap-1 rounded-control bg-surface-soft py-1 pr-1.5 pl-3 text-xs text-ink-soft">
            {filed !== undefined ? (
              <>
                <span className="inline-flex min-w-0 items-center gap-1">
                  <span className="shrink-0">{filed.created ? "Now a space:" : "Moved to"}</span>
                  <SpaceName spaceKey={filed.spaceId} className="font-medium text-ink">
                    {filed.title}
                  </SpaceName>
                </span>
                <Button
                  variant="bare"
                  onClick={() => void undoTriage(sessionId)}
                  className="triage-chip__undo"
                >
                  Undo
                </Button>
              </>
            ) : (
              suggestion !== undefined && (
                <Button
                  variant="bare"
                  onClick={() => void acceptTriage(sessionId)}
                  title={suggestion.rationale}
                  className="triage-chip__accept"
                >
                  <span className="shrink-0">
                    {suggestion.kind === TRIAGE_SUGGESTION_KIND.move
                      ? "Move to"
                      : "Make it a space:"}
                  </span>
                  <span className="flex min-w-0">
                    {suggestion.kind === TRIAGE_SUGGESTION_KIND.move ? (
                      <SpaceName spaceKey={suggestion.spaceId} className="font-medium text-ink">
                        {suggestion.title}
                      </SpaceName>
                    ) : (
                      <span className="truncate font-medium text-ink">{suggestion.title}</span>
                    )}
                    <span className="truncate">
                      ?
                      {suggestion.kind === TRIAGE_SUGGESTION_KIND.move &&
                        " Uses that Space’s local folders."}
                    </span>
                  </span>
                </Button>
              )
            )}
            <Button
              variant="bare"
              onClick={() =>
                filed !== undefined ? closeTriageReceipt(sessionId) : dismissTriage(sessionId)
              }
              aria-label={filed !== undefined ? "Close" : "Dismiss suggestion"}
              data-hit="24"
              className="triage-chip__dismiss"
            >
              <X size={ICON.XS} />
            </Button>
          </div>
        )}
      </div>
    </Collapse>
  );
}
