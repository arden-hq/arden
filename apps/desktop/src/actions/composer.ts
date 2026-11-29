import { afterFrames } from "@/lib/dom/schedule";
import { placeCaretAtEnd } from "@/lib/dom/caret";
import { useStore } from "@/stores";
import { buttonDraftPatch, composerDraftKey } from "@/stores/composer-draft";

export function putInComposer(
  sessionId: string | null,
  text: string,
  { answer }: { readonly answer: boolean }
): void {
  const state = useStore.getState();
  const onStage = state.currentSessionId === sessionId;
  if (onStage) state.setEditingId(null);
  const key = composerDraftKey(sessionId);
  const patch = buttonDraftPatch(state.composers.get(key)?.text ?? "", text);
  state.patchComposerDraft(key, answer ? patch : { ...patch, answerText: null });
  if (!onStage) return;
  afterFrames(1, () => {
    const input = document.getElementById("message-input");
    if (!input) return;
    input.focus();
    placeCaretAtEnd(input);
  });
}
