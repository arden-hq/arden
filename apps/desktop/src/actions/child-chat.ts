import { BRANCH_REQUEST, PARENT_MESSAGE, SESSION_NAME } from "@arden-hq/protocol/sessions";
import { archiveSessionApi, permanentlyDeleteSessionApi, branchSessionApi } from "@/api/sessions";
import { hideToast, showNotice } from "@/lib/toast/toast";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { isApiStatus } from "@/api/core";
import { getState } from "@/stores";
import { refreshSessionSync } from "@/session-sync/client";
import { sendSessionChatMessage } from "@/actions/session-chat";
import { getChatHistoryApi } from "@/api/chat";

export function openChildChatDraft(): void {
  const state = getState();
  if (state.childChatDraft?.phase === "closing") {
    void closeChildChatDraft().then(openChildChatDraft).catch(reportCloseFailure);
    return;
  }
  if (state.childChatDraft) {
    state.setAgentChatPeek(null);
    return;
  }
  const sourceSessionId = state.currentSessionId;
  if (!sourceSessionId) return;
  state.setAgentChatPeek(null);
  state.setChildChatDraft({
    sourceSessionId,
    requestId: crypto.randomUUID(),
    phase: "editing",
    sessionId: null,
    text: ""
  });
}

let pendingSend: Promise<void> | undefined;

export async function sendChildChatDraft(): Promise<void> {
  if (pendingSend) return;
  const operation = submitChildChatDraft();
  pendingSend = operation;
  try {
    await operation;
  } finally {
    if (pendingSend === operation) pendingSend = undefined;
  }
}

async function submitChildChatDraft(): Promise<void> {
  const state = getState();
  const draft = state.childChatDraft;
  if (
    !draft ||
    draft.phase === "open" ||
    draft.phase === "closing" ||
    draft.phase === "sending" ||
    !draft.text.trim()
  )
    return;
  const clientId = draft.phase === "retry" ? draft.clientId : crypto.randomUUID();
  const submittedText = draft.phase === "retry" ? draft.submittedText : draft.text.trim();
  const approvalMode = "ask";
  state.setChildChatDraft({ ...draft, phase: "sending", clientId, submittedText, approvalMode });
  if (getState().childChatDraft?.phase !== "sending")
    throw new Error("Could not save side chat state");

  try {
    const childSessionId = (
      await branchSessionApi(draft.sourceSessionId, {
        request: { kind: BRANCH_REQUEST.keyed, request_id: draft.requestId },
        share_resources: true,
        disposition: "disposable",
        name: { kind: SESSION_NAME.unnamed },
        up_to: { kind: PARENT_MESSAGE.whole }
      })
    ).session_id;
    const currentDraft = getState().childChatDraft;
    if (currentDraft?.requestId === draft.requestId && currentDraft.sessionId !== childSessionId) {
      getState().setChildChatDraft({ ...currentDraft, sessionId: childSessionId });
    }

    if (getState().childChatDraft?.phase === "closing") return;
    await sendSessionChatMessage(childSessionId, submittedText, { clientId, approvalMode });
    refreshSessionSync({ sessionId: childSessionId });
    if (
      getState().childChatDraft?.requestId === draft.requestId &&
      getState().childChatDraft?.phase !== "closing"
    ) {
      getState().setChildChatDraft({
        sourceSessionId: draft.sourceSessionId,
        requestId: draft.requestId,
        phase: "open",
        sessionId: childSessionId
      });
    }
  } finally {
    const currentDraft = getState().childChatDraft;
    if (currentDraft?.requestId === draft.requestId && currentDraft.phase === "sending") {
      getState().setChildChatDraft({ ...currentDraft, phase: "retry" });
    }
  }
}

let pendingClose: Promise<void> | undefined;

export function dismissChildChat(): void {
  void closeChildChatDraft().catch(reportCloseFailure);
}

function reportCloseFailure(error: unknown): void {
  showNotice(
    {
      title: "Couldn’t delete the side chat",
      detail: reportActionFailure("Delete side chat", error),
      status: { word: "Failed", tone: "danger" },
      action: { label: "Retry", onClick: dismissChildChat }
    },
    "side-chat-cleanup"
  );
}

async function closeChildChatDraft(): Promise<void> {
  if (pendingClose) return pendingClose;
  const operation = deleteChildChatDraft();
  pendingClose = operation;
  try {
    await operation;
    hideToast("side-chat-cleanup");
  } finally {
    if (pendingClose === operation) pendingClose = undefined;
  }
}

async function deleteChildChatDraft(): Promise<void> {
  const draft = getState().childChatDraft;
  if (!draft) return;
  if (draft.phase !== "editing") {
    getState().setChildChatDraft({
      sourceSessionId: draft.sourceSessionId,
      requestId: draft.requestId,
      phase: "closing",
      sessionId: draft.sessionId
    });
    if (getState().childChatDraft?.phase !== "closing")
      throw new Error("Could not save side chat state");
    await pendingSend?.catch(() => undefined);
    const current = getState().childChatDraft;
    const sessionId =
      current?.sessionId ??
      (
        await branchSessionApi(draft.sourceSessionId, {
          request: { kind: BRANCH_REQUEST.keyed, request_id: draft.requestId },
          share_resources: true,
          disposition: "disposable",
          name: { kind: SESSION_NAME.unnamed },
          up_to: { kind: PARENT_MESSAGE.whole }
        })
      ).session_id;
    if (current?.requestId === draft.requestId)
      getState().setChildChatDraft({ ...current, sessionId });
    const saved = getState().childChatDraft;
    if (saved?.requestId !== draft.requestId || saved.sessionId !== sessionId)
      throw new Error("Could not save side chat cleanup state");
    await archiveSessionApi(sessionId, { stop: true }).catch(ignoreMissing);
    const history = await getChatHistoryApi({ sessionId, limit: 1 }).catch((error: unknown) => {
      ignoreMissing(error);
      return null;
    });
    if (
      !history?.runtime.pending_approvals.some((approval) => approval.action === "verify_outcome")
    )
      await permanentlyDeleteSessionApi(sessionId, { stop: true }).catch(ignoreMissing);
    getState().setSessions(
      getState().sessions.filter((session) => session.session_id !== sessionId)
    );
  }
  if (getState().childChatDraft?.requestId === draft.requestId) {
    if (getState().agentChatPeek?.sessionId === getState().childChatDraft?.sessionId)
      getState().setAgentChatPeek(null);
    getState().setChildChatDraft(null);
    if (getState().childChatDraft?.requestId === draft.requestId)
      throw new Error("Could not clear side chat state");
  }
}

function ignoreMissing(error: unknown): void {
  if (!isApiStatus(error, 404)) throw error;
}
