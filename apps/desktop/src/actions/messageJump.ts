import { useStore } from "@/stores";
import type { MessageSourceFocus } from "@/domain/chat/messageSourceFocus";
import { followChatTail } from "@/lib/navigation/chatLanding";

export const CHAT_JUMP_WASH_MS = 1400;

let wash: { readonly focus: MessageSourceFocus; readonly timer: number } | undefined;
let lastNonce = 0;

export function focusMessageInChat(
  sessionId: string,
  messageId: string,
  {
    phase = "ready",
    rowId
  }: { readonly phase?: "loading" | "ready"; readonly rowId?: string | undefined } = {}
): MessageSourceFocus {
  if (wash) window.clearTimeout(wash.timer);
  wash = undefined;
  const nonce = Math.max(Date.now(), lastNonce + 1);
  lastNonce = nonce;
  const focus = {
    sessionId,
    messageStartId: messageId,
    nonce,
    phase,
    ...(rowId === undefined ? {} : { rowId })
  };
  useStore.getState().setSourceFocus(focus);
  return focus;
}

export function readyMessageJump(focus: MessageSourceFocus): void {
  const current = useStore.getState().sourceFocus;
  if (!sameJump(current, focus) || current?.phase !== "loading") return;
  useStore.getState().setSourceFocus({ ...current, phase: "ready" });
}

export function completeMessageJump(focus: MessageSourceFocus): void {
  const current = useStore.getState().sourceFocus;
  if (!sameJump(current, focus) || current?.phase !== "ready") return;
  if (wash) window.clearTimeout(wash.timer);
  const settled = { ...current, phase: "settled" } as const;
  useStore.getState().setSourceFocus(settled);
  const timer = window.setTimeout(() => {
    if (useStore.getState().sourceFocus === settled) useStore.getState().setSourceFocus(null);
    if (wash?.focus === settled) wash = undefined;
  }, CHAT_JUMP_WASH_MS);
  wash = { focus: settled, timer };
}

export function abandonMessageJump(focus: MessageSourceFocus): void {
  if (!sameJump(useStore.getState().sourceFocus, focus)) return;
  if (wash) window.clearTimeout(wash.timer);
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
