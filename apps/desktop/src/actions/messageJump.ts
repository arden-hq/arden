import { useStore } from "@/stores";
import {
  type MessageSourceFocus,
  MESSAGE_SOURCE_FOCUS_PHASE
} from "@/domain/chat/messageSourceFocus";
import { followChatTail } from "@/lib/navigation/chatLanding";
import { after, type Cancel } from "@/lib/dom/schedule";

export const CHAT_JUMP_WASH_MS = 1400;

let wash: { readonly focus: MessageSourceFocus; readonly cancel: Cancel } | undefined;
let lastNonce = 0;

export function focusMessageInChat(
  sessionId: string,
  messageId: string,
  {
    phase = "ready",
    rowId
  }: { readonly phase?: "loading" | "ready"; readonly rowId?: string | undefined } = {}
): MessageSourceFocus {
  wash?.cancel();
  wash = undefined;
  const nonce = Math.max(Date.now(), lastNonce + 1);
  lastNonce = nonce;
  const focus = {
    sessionId,
    messageId,
    rowId: rowId ?? null,
    nonce,
    phase
  };
  useStore.getState().setSourceFocus(focus);
  return focus;
}

export function readyMessageJump(focus: MessageSourceFocus): void {
  const current = useStore.getState().sourceFocus;
  if (!sameJump(current, focus) || current?.phase !== MESSAGE_SOURCE_FOCUS_PHASE.loading) return;
  useStore.getState().setSourceFocus({ ...current, phase: "ready" });
}

export function completeMessageJump(focus: MessageSourceFocus): void {
  const current = useStore.getState().sourceFocus;
  if (!sameJump(current, focus) || current?.phase !== MESSAGE_SOURCE_FOCUS_PHASE.ready) return;
  wash?.cancel();
  const settled = { ...current, phase: "settled" } as const;
  useStore.getState().setSourceFocus(settled);
  const cancel = after(CHAT_JUMP_WASH_MS, () => {
    if (useStore.getState().sourceFocus === settled) useStore.getState().setSourceFocus(null);
    if (wash?.focus === settled) wash = undefined;
  });
  wash = { focus: settled, cancel };
}

export function abandonMessageJump(focus: MessageSourceFocus): void {
  if (!sameJump(useStore.getState().sourceFocus, focus)) return;
  wash?.cancel();
  wash = undefined;
  useStore.getState().setSourceFocus(null);
}

export function jumpToLatest(motion: "instant" | "glide"): void {
  useStore.getState().setSourceFocus(null);
  followChatTail({ motion });
}

function sameJump(current: MessageSourceFocus | null, focus: MessageSourceFocus): boolean {
  return current?.sessionId === focus.sessionId && current.nonce === focus.nonce;
}
