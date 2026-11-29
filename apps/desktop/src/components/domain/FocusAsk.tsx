import type { ReactNode } from "react";
import { useMutationState } from "@/hooks/useMutationState";
import type { RunQuestion as Question } from "@arden-hq/protocol/runs";
import { focusOpenLabel, type FocusChoice } from "@arden-hq/protocol/sessions/focus-choices";
import { navigateToAppDestinationRef } from "@/actions/navigation";
import { Button } from "@/components/ui/Button";
import { formatMessageTime, formatPastInWords } from "@/lib/format/format";
import {
  focusDecisions,
  settleFocusChoice,
  useFocusChoice,
  type FocusDecision
} from "@/stores/focusChoices";
import { RUN_QUESTION_STATUS } from "@arden-hq/protocol/runs";
import { CardFoot } from "@/components/ui/CardParts";
import { AskPart, AskShell, type AskHead } from "@/components/ui/AskShell";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { InlineError } from "@/components/ui/InlineError";
import { LOAD_PHASE } from "@/lib/data/loadView";

function openLabel(choice: FocusChoice): string {
  return focusOpenLabel(choice.target);
}

function settledAnswer(choice: FocusChoice | null): string {
  if (choice === null) return "Answered";
  return choice.status === "settled" && choice.decision === "continue_here"
    ? "Continue here"
    : openLabel(choice);
}

function openFailure(result: Awaited<ReturnType<typeof navigateToAppDestinationRef>>) {
  if (result.ok || result.reason === "cancelled") return null;
  return result.reason === "unavailable"
    ? result.error
    : "Couldn’t open that chat. Press Open again.";
}

export function FocusAsk({
  question,
  mutable,
  head,
  record
}: {
  question: Question;
  mutable: boolean;
  head: (when: ReactNode) => AskHead | null;
  record?: string | undefined;
}): React.JSX.Element {
  const entry = useFocusChoice(question);
  const busy = focusDecisions.useStore((state) => state.settling.has(question.question_id));
  const { error, fail: setError } = useMutationState();
  const choice = entry?.value ?? null;
  const settledChoice = choice !== null && choice.status === "settled" ? choice : null;
  const open = async (decision: FocusDecision) => {
    if (choice === null) return;
    setError(null);
    let failure: string | null = null;
    try {
      const receipt = await settleFocusChoice(question, choice, decision);
      if (decision === "open_target") {
        if (receipt !== null) {
          const result = await navigateToAppDestinationRef({
            kind: "session",
            session_ref: receipt.session_ref
          });
          failure = openFailure(result);
        }
      }
    } catch (error) {
      failure = `Couldn’t save that choice. ${reportActionFailure("settle Focus choice", error, { context: { decision } })}`;
    }
    if (failure !== null) setError(failure);
  };

  if (settledChoice !== null || question.status === RUN_QUESTION_STATUS.resolved) {
    const openedRef =
      settledChoice?.decision === "open_target" ? settledChoice.result_session_ref : null;
    return (
      <AskShell
        state="resolved"
        reading="resolved"
        head={head(
          settledChoice?.settled_at ? (
            <>Answered {formatMessageTime(Date.parse(settledChoice.settled_at))}</>
          ) : (
            "Answered"
          )
        )}
        heading={question.content.prompt}
        status={
          openedRef !== null ? (
            <p
              className="flex-none text-[length:var(--text-body)] leading-[var(--leading-reading)]"
              role="status"
            >
              <button
                type="button"
                className="text-ink-soft type-[inherit] font-medium cursor-default hover:text-ink hover:underline hover:decoration-line-strong hover:underline-offset-[3px] focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)] focus-visible:rounded-hair"
                onClick={() =>
                  void navigateToAppDestinationRef({ kind: "session", session_ref: openedRef })
                }
              >
                Open it
              </button>
            </p>
          ) : null
        }
        questionId={question.question_id}
        record={record}
      >
        <AskPart kind="answer">
          <p className="ask-block__answer grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-1.5 my-0 type-chat-detail">
            <span className="ask-block__answer-label text-muted">Your answer:</span>
            <span className="ask-block__answer-text text-ink-soft [overflow-wrap:anywhere]">
              {settledAnswer(settledChoice)}
            </span>
          </p>
        </AskPart>
      </AskShell>
    );
  }

  if (question.status !== RUN_QUESTION_STATUS.open) {
    const paused = question.status === RUN_QUESTION_STATUS.suspended;
    return (
      <AskShell
        state="resolved"
        reading={question.status}
        head={head(paused ? "Paused" : "Closed")}
        heading={question.content.prompt}
        status={
          <p
            className="flex-none text-[length:var(--text-body)] leading-[var(--leading-reading)]"
            role="status"
          >
            {paused ? "Paused while this Task is deferred." : "This question is no longer active."}
          </p>
        }
        questionId={question.question_id}
        record={record}
      />
    );
  }
  const actionable = mutable && choice !== null && entry?.phase === LOAD_PHASE.ready && !busy;
  const failure =
    entry?.phase === LOAD_PHASE.error
      ? "Couldn’t confirm where this would open. The doors reopen once it is read again."
      : error;
  return (
    <AskShell
      state="open"
      reading="open"
      head={head(`Asked ${formatPastInWords(question.created_at)}`)}
      heading={question.content.prompt}
      status={failure ? <InlineError>{failure}</InlineError> : null}
      questionId={question.question_id}
      record={record}
      footer={
        <>
          <CardFoot>
            <Button
              data-focus-door
              size="sm"
              variant="secondary"
              disabled={!actionable}
              onClick={() => void open("open_target")}
            >
              {choice === null ? "Open…" : openLabel(choice)}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={!actionable}
              onClick={() => void open("continue_here")}
            >
              Continue here
            </Button>
          </CardFoot>
        </>
      }
    />
  );
}
