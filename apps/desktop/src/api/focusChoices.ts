import {
  focusChoiceDecoders,
  focusChoiceRequests,
  focusChoiceRoutes,
  type FocusChoice,
  type ResolveFocusChoiceInput,
  type ResolveFocusChoiceResponse
} from "@arden-hq/protocol/sessions/focus-choices";
import { apiDecoded } from "@/api/core";

export type { FocusChoice, ResolveFocusChoiceInput, ResolveFocusChoiceResponse };

export function fetchFocusChoice(spaceId: string, questionId: string): Promise<FocusChoice> {
  return apiDecoded(focusChoiceRoutes.item(spaceId, questionId), focusChoiceDecoders.choice);
}

export function resolveFocusChoice(
  spaceId: string,
  questionId: string,
  input: ResolveFocusChoiceInput
): Promise<ResolveFocusChoiceResponse> {
  return apiDecoded(focusChoiceRoutes.resolve(spaceId, questionId), focusChoiceDecoders.resolved, {
    method: "POST",
    body: focusChoiceRequests.resolve(input)
  });
}
