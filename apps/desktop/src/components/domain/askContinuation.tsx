import "@/components/ui/work-rows.css";
import { type ReactNode } from "react";
import type { RunQuestion as Question } from "@arden-hq/protocol/runs";
import { navigateToRun } from "@/actions/navigation";
import { continuationText } from "@/domain/run/runQuestion";
import { Check, Clock } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";

const CONTINUATION_IS_NEWS_MS = 10 * 60_000;

const CONTINUATION = {
  withdrawn: "withdrawn",
  steered: "steered",
  queued: "queued",
  steering: "steering"
} as const;
const ANSWER_HOLD = "hold";

export function continuationStatus(question: Question): { key: string; line: ReactNode } | null {
  const continuation = question.continuation;
  if (continuation === null || question.resolution?.answer.kind === ANSWER_HOLD) return null;
  if (continuation.kind === CONTINUATION.withdrawn)
    return {
      key: "withdrawn",
      line: (
        <p className="ask-block__status" role="status">
          {continuationText(continuation)}
        </p>
      )
    };
  if (!continuationIsNews(question)) return null;
  if (continuation.kind === CONTINUATION.steered) return null;
  if (continuation.kind === CONTINUATION.queued || continuation.kind === CONTINUATION.steering)
    return {
      key: continuation.kind,
      line: (
        <p className="ask-block__status" role="status">
          <Clock size={ICON.XS} aria-hidden />
          {continuationText(continuation)}
        </p>
      )
    };
  return {
    key: "started",
    line: (
      <p className="ask-block__status" role="status">
        <Check size={ICON.XS} aria-hidden />
        Arden picked this up.{" "}
        <button
          type="button"
          className="ask-block__run"
          onClick={() => void navigateToRun(continuation.run_id)}
        >
          View progress
        </button>
      </p>
    )
  };
}

function continuationIsNews(question: Question): boolean {
  return (
    question.resolution !== null &&
    Date.now() - Date.parse(question.resolution.resolved_at) < CONTINUATION_IS_NEWS_MS
  );
}
