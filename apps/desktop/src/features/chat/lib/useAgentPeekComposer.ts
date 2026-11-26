import { useState, type Dispatch, type SetStateAction } from "react";
import type { ChatApprovalMode } from "@arden-hq/protocol/chat";
import { useMutationState } from "@/hooks/useMutationState";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { sendChildChatDraft } from "@/actions/child-chat";
import { sendSessionChatMessage } from "@/actions/session-chat";
import { withAttachedFiles } from "@/features/chat/lib/composerHelpers";
import { refreshSessionSync } from "@/session-sync/client";
import { CHILD_CHAT_PHASE } from "@/stores/child-chat-draft";
import { type AttachedFile } from "@/stores/composer-draft";
import type { ChildChatDraftState } from "@/stores/peek-types";
import type { UiMessageImage } from "@/stores/message-types";

export type SideDraft = Exclude<ChildChatDraftState, { phase: "closing" }>;

interface Retry {
  readonly clientId: string;
  readonly displayText: string;
  readonly payload: string;
  readonly images: UiMessageImage[];
  readonly approvalMode: ChatApprovalMode | undefined;
}

export interface AgentPeekComposerState {
  draft: string;
  setDraft: (value: string) => void;
  submittedText: string | undefined;
  images: UiMessageImage[];
  setImages: Dispatch<SetStateAction<UiMessageImage[]>>;
  files: AttachedFile[];
  setFiles: Dispatch<SetStateAction<AttachedFile[]>>;
  retry: Retry | null;
  preparing: boolean;
  sending: boolean;
  sendError: string | null;
  setSendError: (message: string | null) => void;
  composerText: string;
  send: () => void;
}

export function useAgentPeekComposer({
  side,
  sessionId,
  childChat,
  follow
}: {
  side: SideDraft | undefined;
  sessionId: string | null;
  childChat: boolean;
  follow: () => void;
}): AgentPeekComposerState {
  const [draft, setDraft] = useState("");
  const [submittedText, setSubmittedText] = useState<string>();
  const [images, setImages] = useState<UiMessageImage[]>([]);
  const [files, setFiles] = useState<AttachedFile[]>([]);
  const sendState = useMutationState();
  const sending = sendState.busy;
  const [retry, setRetry] = useState<Retry | null>(null);
  const preparing = side !== undefined && side.phase !== CHILD_CHAT_PHASE.open;
  const composerText = preparing ? side.text : (retry?.displayText ?? draft);
  const { error: sendError, fail: setSendError } = sendState;
  const send = () => {
    if (!composerText.trim() || sending || side?.phase === CHILD_CHAT_PHASE.sending) return;
    follow();
    if (preparing) {
      setSubmittedText(composerText.trim());
      setSendError(null);
      void sendChildChatDraft().catch((error) =>
        setSendError(reportActionFailure("Start side chat", error))
      );
      return;
    }
    if (sessionId === null) return;
    const text = retry?.payload ?? withAttachedFiles(draft.trim(), files);
    const pendingImages = retry?.images ?? images;
    const clientId = retry?.clientId ?? crypto.randomUUID();
    const approvalMode: ChatApprovalMode | undefined = childChat ? "ask" : retry?.approvalMode;
    const options = {
      clientId,
      ...(approvalMode === undefined ? {} : { approvalMode }),
      images: pendingImages
    };
    void sendState.run(
      async () => {
        try {
          await sendSessionChatMessage(sessionId, text, options);
        } catch (error) {
          setRetry(
            (current) =>
              current ?? {
                clientId,
                displayText: draft,
                payload: text,
                images: pendingImages,
                approvalMode
              }
          );
          throw error;
        }
        refreshSessionSync({ sessionId });
        setDraft("");
        setImages([]);
        setFiles([]);
        setRetry(null);
      },
      (error) =>
        `Couldn’t send this message. ${reportActionFailure("send chat message", error, {
          context: { sessionId },
          refused: "The agent may have finished."
        })} Your text is still here.`
    );
  };
  return {
    draft,
    setDraft,
    submittedText,
    images,
    setImages,
    files,
    setFiles,
    retry,
    preparing,
    sending,
    sendError,
    setSendError,
    composerText,
    send
  };
}
