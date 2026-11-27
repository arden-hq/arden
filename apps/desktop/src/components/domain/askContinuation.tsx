import "@/components/ui/work-rows.css";
import { type ReactNode } from "react";
import type { RunQuestion as Question } from "@arden-hq/protocol/runs";
import { navigateToRun } from "@/actions/navigation";
import { continuationText, resolutionOf } from "@/domain/run/runQuestion";
import { Check, Clock } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import {
  RUN_QUESTION_ANSWER as RUN_QUESTION_ANSWER_KIND,
  RUN_QUESTION_CONTINUATION as RUN_QUESTION_CONTINUATION_KIND
} from "@arden-hq/protocol/runs";

const CONTINUATION_IS_NEWS_MS = 10 * 60_000;

export function continuationStatus(question: Question): { key: string; line: ReactNode } | null {
  const continuation = question.continuation;
  if (
    continuation.kind === RUN_QUESTION_CONTINUATION_KIND.none ||
    resolutionOf(question)?.answer.kind === RUN_QUESTION_ANSWER_KIND.hold
  )
    return null;
  if (continuation.kind === RUN_QUESTION_CONTINUATION_KIND.withdrawn)
    return {
      key: "withdrawn",
      line: (
        <p className="ask-block__status" role="status">
          {continuationText(continuation)}
        </p>
      )
    };
  if (!continuationIsNews(question)) return null;
  if (continuation.kind === RUN_QUESTION_CONTINUATION_KIND.steered) return null;
  if (
    continuation.kind === RUN_QUESTION_CONTINUATION_KIND.queued ||
    continuation.kind === RUN_QUESTION_CONTINUATION_KIND.steering
  )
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
  const resolution = resolutionOf(question);
  return (
    resolution !== undefined &&
    Date.now() - Date.parse(resolution.resolved_at) < CONTINUATION_IS_NEWS_MS
  );
}
