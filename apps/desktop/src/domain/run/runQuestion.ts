import {
  QUESTION_PART,
  QUESTION_RESOLUTION,
  QUESTION_TEXT,
  type ResolveRunQuestionInput,
  type RunQuestion
} from "@arden-hq/protocol/runs";
import {
  RUN_QUESTION_ANSWER as RUN_QUESTION_ANSWER_KIND,
  RUN_QUESTION_CONTINUATION as RUN_QUESTION_CONTINUATION_KIND,
  RUN_QUESTION_TIMER_STATUS,
  ANSWER_WITHDRAWAL_REASON as RUN_QUESTION_WITHDRAWAL_REASON
} from "@arden-hq/protocol/runs";

export function mergeRunQuestion(
  existing: RunQuestion | undefined,
  incoming: RunQuestion
): RunQuestion {
  if (existing === undefined) return incoming;
  if (
    existing.timer.kind === QUESTION_PART.present &&
    existing.timer.status !== RUN_QUESTION_TIMER_STATUS.pending &&
    incoming.resolution.kind === QUESTION_RESOLUTION.unresolved &&
    (incoming.timer.kind === QUESTION_PART.none ||
      incoming.timer.status === RUN_QUESTION_TIMER_STATUS.pending)
  )
    return existing;
  if (existing.resolution.kind === QUESTION_RESOLUTION.unresolved) return incoming;
  if (incoming.resolution.kind === QUESTION_RESOLUTION.unresolved) return existing;
  if (
    existing.continuation.kind !== RUN_QUESTION_CONTINUATION_KIND.none &&
    !isWaiting(existing.continuation)
  )
    return existing;
  if (
    existing.continuation.kind !== RUN_QUESTION_CONTINUATION_KIND.none &&
    incoming.continuation.kind === RUN_QUESTION_CONTINUATION_KIND.none
  )
    return existing;
  return incoming;
}

function isWaiting(continuation: RunQuestion["continuation"]): boolean {
  return (
    continuation.kind === RUN_QUESTION_CONTINUATION_KIND.queued ||
    continuation.kind === RUN_QUESTION_CONTINUATION_KIND.steering
  );
}

export function pickedAnswer(
  question: RunQuestion,
  picked: ReadonlySet<string>,
  typed: string | undefined
): ResolveRunQuestionInput["answer"] | undefined {
  const text = typed?.trim() ?? "";
  const ids = question.content.choices
    .filter((choice) => picked.has(choice.id))
    .map((choice) => choice.id);
  if (ids.length === 0) return text ? { kind: RUN_QUESTION_ANSWER_KIND.text, text } : undefined;
  return {
    kind: RUN_QUESTION_ANSWER_KIND.choices,
    choice_ids: ids,
    typed: text ? { kind: QUESTION_TEXT.given, text } : { kind: QUESTION_TEXT.none }
  };
}

export function questionAnswerFailureMessage(
  answer: ResolveRunQuestionInput["answer"],
  reason: string
): string {
  return answer.kind === RUN_QUESTION_ANSWER_KIND.text ||
    (answer.kind === RUN_QUESTION_ANSWER_KIND.choices && answer.typed.kind === QUESTION_TEXT.given)
    ? `Couldn’t save your answer. ${reason} Your text is still here.`
    : `Couldn’t save your answer. ${reason}`;
}

export function continuationText(
  continuation: Extract<
    RunQuestion["continuation"],
    { readonly kind: "queued" | "steering" | "withdrawn" }
  >
): string {
  if (continuation.kind === RUN_QUESTION_CONTINUATION_KIND.queued)
    return "Saved. Arden is finishing another step first.";
  if (continuation.kind === RUN_QUESTION_CONTINUATION_KIND.steering)
    return "Saved. Arden reads it after its current step.";
  switch (continuation.reason) {
    case RUN_QUESTION_WITHDRAWAL_REASON.executionAllowanceUnavailable:
      return "Your answer is saved, but Arden can no longer continue this run.";
    case RUN_QUESTION_WITHDRAWAL_REASON.destinationDeleted:
      return "Your answer is saved, but the Chat was deleted. Start a new Chat to continue.";
    case RUN_QUESTION_WITHDRAWAL_REASON.taskChanged:
      return "Your answer is saved. The Task changed, so review it before starting work again.";
    case RUN_QUESTION_WITHDRAWAL_REASON.spacePolicyChanged:
      return "Your answer is saved. The Space changed, so check it before starting work again.";
  }
}

export type ResolvedQuestion = Extract<RunQuestion["resolution"], { readonly kind: "resolved" }>;
export type QuestionTimer = Extract<RunQuestion["timer"], { readonly kind: "present" }>;

export function resolutionOf(question: RunQuestion): ResolvedQuestion | undefined {
  return question.resolution.kind === QUESTION_RESOLUTION.resolved
    ? question.resolution
    : undefined;
}

export function timerOf(question: RunQuestion): QuestionTimer | undefined {
  return question.timer.kind === QUESTION_PART.present ? question.timer : undefined;
}

export function questionDetailText(detail: RunQuestion["content"]["detail"]): string | null {
  return detail.kind === QUESTION_TEXT.given ? detail.text : null;
}
