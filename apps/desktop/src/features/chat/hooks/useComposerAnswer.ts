import { RUN_QUESTION_STATUS } from "@/lib/protocolValues/runs";
import { resolveQuestion } from "@/actions/questions";
import { useMutationState } from "@/hooks/useMutationState";
import { pickedAnswer, questionAnswerFailureMessage } from "@/domain/run/runQuestion";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { answerInComposer, useQuestionStore } from "@/stores/questions";

export function useComposerAnswer(sessionId: string | null): {
  active: boolean;
  error: string | null;
  stop: () => void;
  send: (text: string, restore: () => void) => void;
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
    send: (text, restore) => {
      if (answering === undefined || question === undefined) return;
      const answer = pickedAnswer(question, answering.picked, text);
      if (answer === undefined) return;
      setError(null);
      answerInComposer(null);
      resolveQuestion(question, answer).catch((cause: unknown) => {
        restore();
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
      });
    }
  };
}
