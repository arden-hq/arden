import type { ResolveRunQuestionInput, RunQuestion } from "@arden-hq/protocol/runs";

export function mergeRunQuestion(
  existing: RunQuestion | undefined,
  incoming: RunQuestion
): RunQuestion {
  if (
    existing?.timer !== undefined &&
    existing.timer.status !== "pending" &&
    !incoming.resolution &&
    (incoming.timer === undefined || incoming.timer.status === "pending")
  )
    return existing;
  if (!existing?.resolution) return incoming;
  if (!incoming.resolution) return existing;
  if (existing.continuation && !isWaiting(existing.continuation)) return existing;
  if (existing.continuation && !incoming.continuation) return existing;
  return incoming;
}

function isWaiting(continuation: NonNullable<RunQuestion["continuation"]>): boolean {
  return continuation.kind === "queued" || continuation.kind === "steering";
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
  if (ids.length === 0) return text ? { kind: "text", text } : undefined;
  return text ? { kind: "choices", choice_ids: ids, text } : { kind: "choices", choice_ids: ids };
}

export function questionAnswerFailureMessage(
  answer: ResolveRunQuestionInput["answer"],
  reason: string
): string {
  return answer.kind === "text" || (answer.kind === "choices" && answer.text !== undefined)
    ? `Couldn’t save your answer. ${reason} Your text is still here.`
    : `Couldn’t save your answer. ${reason}`;
}

export function continuationText(
  continuation: Exclude<NonNullable<RunQuestion["continuation"]>, { kind: "started" | "steered" }>
): string {
  if (continuation.kind === "queued") return "Saved. Arden is finishing another step first.";
  if (continuation.kind === "steering") return "Saved. Arden reads it after its current step.";
  switch (continuation.reason) {
    case "execution_allowance_unavailable":
      return "Your answer is saved, but Arden can no longer continue this run.";
    case "destination_deleted":
      return "Your answer is saved, but the Chat was deleted. Start a new Chat to continue.";
    case "task_changed":
      return "Your answer is saved. The Task changed, so review it before starting work again.";
    case "space_policy_changed":
      return "Your answer is saved. The Space changed, so check it before starting work again.";
  }
}
