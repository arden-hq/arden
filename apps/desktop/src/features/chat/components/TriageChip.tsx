import { BareButton } from "@/components/ui/Button";
import { CloseButton } from "@/components/ui/CloseButton";
import { acceptTriage, closeTriageReceipt, dismissTriage, undoTriage } from "@/actions/triage";
import { selectSettledSession } from "@/stores/session-sets";
import { SpaceName } from "@/components/domain/space-mark/SpaceName";
import { Collapse } from "@/components/ui/Collapse";
import { useStore } from "@/stores";
import { triageSuggestion } from "@/stores/triage-domain";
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
          <div className="inline-flex max-w-full items-center gap-1 rounded-control bg-surface-soft shadow-[var(--shadow-1)] py-1 pr-1.5 pl-3 text-xs text-ink-soft">
            {filed !== undefined ? (
              <>
                <span className="inline-flex min-w-0 items-center gap-1">
                  <span className="shrink-0">{filed.created ? "Now a space:" : "Moved to"}</span>
                  <SpaceName spaceKey={filed.spaceId} className="font-medium text-ink">
                    {filed.title}
                  </SpaceName>
                </span>
                <BareButton
                  onClick={() => void undoTriage(sessionId)}
                  className="shrink-0 rounded-control px-1.5 transition-colors duration-[var(--motion-snap)] ease-[var(--smooth-out)] [@media(hover:hover)]:hover:bg-state-hover-bg [@media(hover:hover)]:hover:text-ink"
                >
                  Undo
                </BareButton>
              </>
            ) : (
              suggestion !== undefined && (
                <BareButton
                  onClick={() => void acceptTriage(sessionId)}
                  title={suggestion.rationale}
                  className="inline-flex min-w-0 items-center gap-1 transition-transform duration-[var(--motion-snap)] ease-[var(--smooth-out)] active:scale-[0.98] [@media(hover:hover)]:hover:text-ink"
                >
                  <span className="shrink-0">
                    {suggestion.kind === "move" ? "Move to" : "Make it a space:"}
                  </span>
                  <span className="flex min-w-0">
                    {suggestion.kind === "move" ? (
                      <SpaceName spaceKey={suggestion.spaceId} className="font-medium text-ink">
                        {suggestion.title}
                      </SpaceName>
                    ) : (
                      <span className="truncate font-medium text-ink">{suggestion.title}</span>
                    )}
                    <span className="truncate">
                      ?{suggestion.kind === "move" && " Uses that Space’s local folders."}
                    </span>
                  </span>
                </BareButton>
              )
            )}
            <CloseButton
              variant="bare"
              onClick={() =>
                filed !== undefined ? closeTriageReceipt(sessionId) : dismissTriage(sessionId)
              }
              aria-label={filed !== undefined ? "Close" : "Dismiss suggestion"}
              data-hit="24"
              className="grid shrink-0 size-5 place-items-center rounded-control text-whisper transition-colors duration-[var(--motion-snap)] ease-[var(--smooth-out)] [@media(hover:hover)]:hover:bg-state-hover-bg [@media(hover:hover)]:hover:text-ink-soft"
            ></CloseButton>
          </div>
        )}
      </div>
    </Collapse>
  );
}
