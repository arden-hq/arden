import { RUN_QUESTION_ANSWER, RUN_TASK_BINDING } from "@arden-hq/protocol/runs";
import type { ResolveRunQuestionInput, RunQuestion } from "@arden-hq/protocol/runs";
import { fetchInbox } from "@/actions/inbox-view";
import { answerQuestion } from "@/api/questions";
import { publishExact, refreshQuestions, useQuestionStore } from "@/stores/questions";

const attempts = new Map<string, { signature: string; input: ResolveRunQuestionInput }>();
const waiting = new Set<string>();

export async function resolveQuestion(
  question: RunQuestion,
  answer: ResolveRunQuestionInput["answer"]
): Promise<void> {
  const id = question.question_id;
  if (answer.kind === RUN_QUESTION_ANSWER.wait) {
    if (waiting.has(id) || useQuestionStore.getState().busy.has(id)) return;
    waiting.add(id);
    try {
      publishExact(await answerQuestion(id, { client_id: crypto.randomUUID(), answer }));
    } catch (error) {
      const itemId =
        question.context.task.kind === RUN_TASK_BINDING.task
          ? question.context.task.item_id
          : undefined;
      await refreshQuestions({
        session_id: question.session_id,
        item_id: itemId ?? null,
        space_ids: null
      });
      throw error;
    } finally {
      waiting.delete(id);
      void fetchInbox();
    }
    return;
  }
  if (useQuestionStore.getState().busy.has(id)) return;
  const signature = JSON.stringify(answer);
  const prior = attempts.get(id);
  const input =
    prior?.signature === signature ? prior.input : { client_id: crypto.randomUUID(), answer };
  attempts.set(id, { signature, input });
  useQuestionStore.setState((state) => ({ busy: new Set(state.busy).add(id) }));
  try {
    publishExact(await answerQuestion(id, input));
    attempts.delete(id);
  } catch (error) {
    const itemId =
      question.context.task.kind === RUN_TASK_BINDING.task
        ? question.context.task.item_id
        : undefined;
    await refreshQuestions({
      session_id: question.session_id,
      item_id: itemId ?? null,
      space_ids: null
    });
    throw error;
  } finally {
    useQuestionStore.setState((state) => {
      const busy = new Set(state.busy);
      busy.delete(id);
      return { busy };
    });
    void fetchInbox();
  }
}
