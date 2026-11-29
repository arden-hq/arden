import { useQueries, useQuery } from "@tanstack/react-query";
import { QUESTION_PART, type RunQuestion } from "@arden-hq/protocol/runs";
import { isApiStatus } from "@/api/core";
import {
  fetchFocusChoice,
  resolveFocusChoice,
  type FocusChoice,
  type ResolveFocusChoiceInput,
  type ResolveFocusChoiceResponse
} from "@/api/focusChoices";
import { type RemoteEntry } from "@/lib/data/loadView";
import {
  createRemoteDecisions,
  fetchLatestQuery,
  queryClient,
  readWhenServiceReady,
  remoteEntryOf,
  type RemoteDecisions
} from "@/lib/data/queryClient";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { refreshQuestions, rememberOwnFocusChoice, useQuestionStore } from "@/stores/questions";

export type FocusDecision = ResolveFocusChoiceInput["decision"];

export type FocusChoiceEntry = RemoteEntry<FocusChoice | null>;

const focusChoiceKey = (questionId: string) => ["focus-choice", questionId] as const;

const readFocusChoice = (spaceId: string, questionId: string, signal?: AbortSignal) =>
  readWhenServiceReady(() => fetchFocusChoice(spaceId, questionId), signal);

export const focusDecisions: RemoteDecisions<FocusDecision> =
  createRemoteDecisions<FocusDecision>();

export function refreshFocusChoice(spaceId: string, questionId: string): Promise<void> {
  return fetchLatestQuery(focusChoiceKey(questionId), ({ signal }) =>
    readFocusChoice(spaceId, questionId, signal)
  ).then(
    () => undefined,
    () => undefined
  );
}

export async function resyncFocusChoices(): Promise<boolean> {
  const targets = [...useQuestionStore.getState().records.values()].flatMap((question) =>
    question.focus_choice.kind === QUESTION_PART.present
      ? [{ spaceId: question.focus_choice.space_id, questionId: question.question_id }]
      : []
  );
  await Promise.all(
    targets.map(({ spaceId, questionId }) => refreshFocusChoice(spaceId, questionId))
  );
  return targets.every(
    ({ questionId }) => queryClient.getQueryState(focusChoiceKey(questionId))?.status === "success"
  );
}

export function useFocusChoice(question: RunQuestion): FocusChoiceEntry | null {
  const spaceId =
    question.focus_choice.kind === QUESTION_PART.present ? question.focus_choice.space_id : null;
  const revision =
    question.focus_choice.kind === QUESTION_PART.present ? question.focus_choice.revision : null;
  const questionId = question.question_id;
  const result = useQuery(
    {
      queryKey: focusChoiceKey(questionId),
      queryFn: ({ signal }) =>
        spaceId === null ? Promise.resolve(null) : readFocusChoice(spaceId, questionId, signal),
      enabled: spaceId !== null,
      staleTime: Infinity
    },
    queryClient
  );
  const stale =
    spaceId !== null &&
    revision !== null &&
    result.data !== undefined &&
    result.data !== null &&
    result.data.revision < revision;
  useAsyncWork(() => {
    if (stale && spaceId !== null && !result.isFetching) {
      void refreshFocusChoice(spaceId, questionId);
    }
  }, [stale, spaceId, questionId, result.isFetching]);
  return spaceId === null
    ? null
    : remoteEntryOf(result.data, result.isError, result.error, result.isFetching);
}

export function useOpenedChatRefs(questionIds: readonly string[]): readonly string[] {
  return useQueries(
    {
      queries: questionIds.map((id) => ({
        queryKey: focusChoiceKey(id),
        queryFn: async (): Promise<FocusChoice | null> => null,
        enabled: false,
        staleTime: Infinity
      })),
      combine: (results) =>
        results.flatMap((result) => {
          const choice = result.data;
          return choice?.status === "settled" && choice.result_session_ref !== null
            ? [choice.result_session_ref]
            : [];
        })
    },
    queryClient
  );
}

export function settleFocusChoice(
  question: RunQuestion,
  choice: FocusChoice,
  decision: FocusDecision
): Promise<ResolveFocusChoiceResponse | null> {
  return focusDecisions.run(question.question_id, decision, async (clientId) => {
    rememberOwnFocusChoice({ question, choice, decision, clientId });
    try {
      const receipt = await resolveFocusChoice(choice.space_id, question.question_id, {
        expected_revision: choice.revision,
        client_id: clientId,
        decision
      });
      queryClient.setQueryData<FocusChoice>(focusChoiceKey(question.question_id), receipt.choice);
      void refreshQuestions({
        session_id: question.session_id,
        item_id: null,
        space_ids: [choice.space_id]
      });
      return receipt;
    } catch (error) {
      if (isApiStatus(error, 409)) {
        await refreshFocusChoice(choice.space_id, question.question_id);
      }
      throw error;
    }
  });
}
