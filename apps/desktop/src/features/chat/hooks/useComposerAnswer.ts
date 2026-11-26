import { RUN_QUESTION_STATUS } from "@/lib/protocolValues/runs";
import { resolveQuestion } from "@/actions/questions";
import { useMutationState } from "@/hooks/useMutationState";
import { pickedAnswer, questionAnswerFailureMessage } from "@/domain/run/runQuestion";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { answerInComposer, useQuestionStore } from "@/stores/questions";
import type { DraftSettlement } from "@/stores/composer-draft";

export function useComposerAnswer(sessionId: string | null): {
  active: boolean;
  error: string | null;
  stop: () => void;
  send: (text: string, settleDraft: DraftSettlement) => void;
} {
  const answering = useQuestionStore((state) =>
    sessionId !== null && state.answering?.sessionId === sessionId ? state.answering : undefined
  );
  const question = useQuestionStore((state) =>
    answering === undefined ? undefined : state.records.get(answering.questionId)
  );
  const { error, fail: setError } = useMutationState();
  return {
    active: answering !== undefined && question?.status === RUN_QUESTION_STATUS.open,
    error,
    stop: () => {
      setError(null);
      answerInComposer(null);
    },
    send: (text, settleDraft) => {
      const answer =
        answering !== undefined && question !== undefined
          ? pickedAnswer(question, answering.picked, text)
          : undefined;
      if (answering === undefined || question === undefined || answer === undefined) {
        settleDraft(true);
        return;
      }
      setError(null);
      answerInComposer(null);
      void resolveQuestion(question, answer).then(
        () => settleDraft(false),
        (cause: unknown) => {
          const newer = useQuestionStore.getState().answering;
          if (settleDraft(newer?.sessionId !== answering.sessionId) && newer === null)
            answerInComposer(answering);
          setError(
            questionAnswerFailureMessage(
              answer,
              reportActionFailure("answer question", cause, {
                context: { questionId: question.question_id },
                refused: "It may already be answered; reload the question to see where it stands."
              })
            )
          );
        }
      );
    }
  };
}
