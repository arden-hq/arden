import { QUESTION_PART } from "@arden-hq/protocol/runs";
import { useCallback, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import type { RunQuestion } from "@arden-hq/protocol/runs";
import { isApiStatus } from "@/api/core";
import {
  fetchFocusChoice,
  resolveFocusChoice,
  type FocusChoice,
  type ResolveFocusChoiceInput,
  type ResolveFocusChoiceResponse
} from "@/api/focusChoices";
import {
  createRemoteCollection,
  createRemoteDecisions,
  type RemoteEntry
} from "@/lib/data/remoteCollection";
import { refreshQuestions, rememberOwnFocusChoice, useQuestionStore } from "@/stores/questions";
import { FOCUS_CHOICE_STATUS } from "@/lib/protocolValues/sessions";

export type FocusDecision = ResolveFocusChoiceInput["decision"];

export type FocusChoiceEntry = RemoteEntry<FocusChoice | null>;
interface FocusChoiceRequest {
  readonly spaceId: string;
  readonly questionId: string;
}

const focusChoices = createRemoteCollection<FocusChoiceRequest, FocusChoice | null>({
  name: "focus",
  keyOf: (request) => request.questionId,
  read: (request) => fetchFocusChoice(request.spaceId, request.questionId),
  initial: null,
  refreshing: "loading"
});
export const focusDecisions = createRemoteDecisions<FocusDecision>();

export function refreshFocusChoice(spaceId: string, questionId: string): Promise<void> {
  return focusChoices.refresh({ spaceId, questionId });
}

export function resyncFocusChoices(): Promise<boolean> {
  return focusChoices.resync(
    [...useQuestionStore.getState().records.values()].flatMap((question) =>
      question.focus_choice.kind === QUESTION_PART.present
        ? [{ spaceId: question.focus_choice.space_id, questionId: question.question_id }]
        : []
    )
  );
}

export function useFocusChoice(question: RunQuestion): FocusChoiceEntry | null {
  const spaceId =
    question.focus_choice.kind === QUESTION_PART.present ? question.focus_choice.space_id : null;
  const revision =
    question.focus_choice.kind === QUESTION_PART.present ? question.focus_choice.revision : null;
  const questionId = question.question_id;
  const request = useMemo(
    () => (spaceId === null ? null : { spaceId, questionId }),
    [spaceId, questionId]
  );
  const stale = useCallback(
    (held: FocusChoiceEntry) =>
      revision !== null && held.value !== null && held.value.revision < revision,
    [revision]
  );
  return focusChoices.useEntry(request, stale);
}

export function useOpenedChatRefs(questionIds: readonly string[]): readonly string[] {
  return focusChoices.useStore(
    useShallow((state) =>
      questionIds.flatMap((id) => {
        const choice = state.entries.get(id)?.value;
        return choice?.status === FOCUS_CHOICE_STATUS.settled && choice.result_session_ref !== null
          ? [choice.result_session_ref]
          : [];
      })
    )
  );
}

export function settleFocusChoice(
  question: RunQuestion,
  choice: FocusChoice,
  decision: FocusDecision
): Promise<ResolveFocusChoiceResponse | null> {
  const request = { spaceId: choice.space_id, questionId: question.question_id };
  return focusDecisions.run(question.question_id, decision, async (clientId) => {
    rememberOwnFocusChoice({ question, choice, decision, clientId });
    try {
      const receipt = await resolveFocusChoice(choice.space_id, question.question_id, {
        expected_revision: choice.revision,
        client_id: clientId,
        decision
      });
      focusChoices.land(request, () => ({ value: receipt.choice, phase: "ready" }));
      void refreshQuestions({
        session_id: question.session_id,
        item_id: null,
        space_ids: [choice.space_id]
      });
      return receipt;
    } catch (error) {
      if (isApiStatus(error, 409)) await focusChoices.refresh(request);
      throw error;
    }
  });
}
