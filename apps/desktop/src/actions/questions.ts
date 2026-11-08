import type { ResolveRunQuestionInput, RunQuestion } from "@arden-hq/protocol/runs";
import { fetchInbox } from "@/actions/inbox-view";
import { answerQuestion } from "@/api/questions";
import { invalidateHomeLetter } from "@/lib/data/homeChanges";
import { publishExact, refreshQuestions, useQuestionStore } from "@/stores/questions";

const attempts = new Map<string, { signature: string; input: ResolveRunQuestionInput }>();

export async function resolveQuestion(
  question: RunQuestion,
  answer: ResolveRunQuestionInput["answer"]
): Promise<void> {
  const id = question.question_id;
  if (useQuestionStore.getState().busy.has(id)) return;
  const signature = JSON.stringify(answer);
  const prior = attempts.get(id);
  const input =
    prior?.signature === signature ? prior.input : { client_id: crypto.randomUUID(), answer };
  attempts.set(id, { signature, input });
  useQuestionStore.setState((state) => ({ busy: new Set(state.busy).add(id) }));
  try {
    publishExact(await answerQuestion(id, input));
    invalidateHomeLetter();
    attempts.delete(id);
  } catch (error) {
    const itemId = question.context.task?.item_id;
    await refreshQuestions({
      session_id: question.session_id,
      ...(itemId === undefined ? {} : { item_id: itemId })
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
