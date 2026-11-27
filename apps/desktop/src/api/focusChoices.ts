import {
  focusChoiceRequests,
  focusChoiceRoutes,
  type FocusChoice,
  type ResolveFocusChoiceInput,
  type ResolveFocusChoiceResponse
} from "@arden-hq/protocol/sessions/focus-choices";
import { apiJson } from "@/api/core";

export type { FocusChoice, ResolveFocusChoiceInput, ResolveFocusChoiceResponse };

export function fetchFocusChoice(spaceId: string, questionId: string): Promise<FocusChoice> {
  return apiJson<FocusChoice>(focusChoiceRoutes.item(spaceId, questionId));
}

export function resolveFocusChoice(
  spaceId: string,
  questionId: string,
  input: ResolveFocusChoiceInput
): Promise<ResolveFocusChoiceResponse> {
  return apiJson<ResolveFocusChoiceResponse>(focusChoiceRoutes.resolve(spaceId, questionId), {
    method: "POST",
    body: focusChoiceRequests.resolve(input)
  });
}
