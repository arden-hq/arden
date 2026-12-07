import "@/components/layout/transcript.css";
import clsx from "clsx";
import { memo, useState } from "react";
import { sendMessage } from "@/actions/send-message";
import { Button } from "@/components/ui/Button";
import { CodeWell } from "@/components/ui/CodeWell";
import { Collapse } from "@/components/ui/Collapse";
import { Marker, MarkerContent } from "@/components/ui/Marker";
import {
  SOURCE_FOCUS_CLASS,
  entryAnimation,
  useMessage,
  useRoleMessage,
  useSourceFocused
} from "@/features/chat/lib/messageShared";
import { openProblemReport } from "@/lib/desktop/serviceScreen";
import { useStore, type UiMessage } from "@/stores";
import { selectDraft } from "@/stores/composer-draft";
import { UI_ROLE, type UiMessageOf } from "@/stores/message-types";
import { isHiddenUserRow } from "@/stores/transcript-display";

function failedTurnPrompt(
  view: {
    readonly running: boolean;
    readonly order: ReadonlyArray<string>;
    readonly messages: ReadonlyMap<string, UiMessage>;
  },
  errorId: string
): UiMessageOf<typeof UI_ROLE.user> | undefined {
  if (view.running) return undefined;
  const error = view.messages.get(errorId);
  if (error?.role !== UI_ROLE.error || error.turnId === null || !error.retryable) return undefined;
  const at = view.order.lastIndexOf(errorId);
  if (at < 0) return undefined;
  for (const id of view.order.slice(at + 1)) {
    const later = view.messages.get(id);
    if (
      later !== undefined &&
      ((later.role === UI_ROLE.user && !isHiddenUserRow(later)) ||
        later.role === UI_ROLE.automation ||
        later.role === UI_ROLE.error)
    )
      return undefined;
  }
  let prompt: UiMessageOf<typeof UI_ROLE.user> | undefined;
  for (const id of view.order.slice(0, at)) {
    const m = view.messages.get(id);
    if (
      m?.role === UI_ROLE.user &&
      m.turnId === error.turnId &&
      m.turnShell !== true &&
      m.sender === null &&
      m.questionAnswerId === null &&
      m.connection === null &&
      (m.content.trim() !== "" || m.images.length > 0)
    )
      prompt = m;
  }
  return prompt;
}

async function retryFailedTurn(errorId: string): Promise<boolean> {
  const state = useStore.getState();
  const prompt = failedTurnPrompt(state, errorId);
  if (prompt === undefined) return false;
  const draft = selectDraft(state);
  state.setEditingId(prompt.id);
  const sent = await sendMessage(prompt.content, {
    ...(prompt.images.length === 0 ? {} : { images: prompt.images }),
    ...(prompt.replyTo === null ? {} : { replyTo: prompt.replyTo })
  });
  const after = useStore.getState();
  if (!sent && after.editingId === prompt.id) {
    after.setEditingId(null);
    after.setDraft(draft);
  }
  return sent;
}

export const StatusMessage = memo(function StatusMessage({ id }: { id: string }) {
  const message = useMessage(id);
  const sourceFocused = useSourceFocused(id);
  if (!message) return null;
  return (
    <article
      className={clsx(
        "grid grid-cols-[minmax(0,1fr)] transition-[background-color,box-shadow] duration-panel",
        entryAnimation(message, "animate-fade-in"),
        sourceFocused && SOURCE_FOCUS_CLASS
      )}
      data-id={id}
      data-source-focus={sourceFocused ? "true" : undefined}
      data-source-index={message.sourceIndex}
    >
      <Marker variant="separator">
        <MarkerContent>{message.content}</MarkerContent>
      </Marker>
    </article>
  );
});

export const ErrorMessage = memo(function ErrorMessage({ id }: { id: string }) {
  const message = useRoleMessage(id, UI_ROLE.error);
  const sourceFocused = useSourceFocused(id);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const canRetry = useStore((state) => failedTurnPrompt(state, id) !== undefined);
  const [retrying, setRetrying] = useState(false);
  if (!message) return null;
  const detail = message.detail;
  const retry = canRetry && (
    <Button
      variant="ghost"
      size="sm"
      disabled={retrying}
      onClick={() => {
        setRetrying(true);
        void retryFailedTurn(id).finally(() => setRetrying(false));
      }}
    >
      Try again
    </Button>
  );
  return (
    <article
      className={clsx(
        "board-error-message grid grid-cols-[minmax(0,1fr)] transition-[background-color,box-shadow] duration-panel",
        entryAnimation(message, "animate-fade-in"),
        sourceFocused && SOURCE_FOCUS_CLASS
      )}
      data-id={id}
      data-source-focus={sourceFocused ? "true" : undefined}
      data-source-index={message.sourceIndex}
    >
      <div
        role="alert"
        className="chat-card rounded-panel shadow-[var(--shadow-1)] bg-bad-soft border border-bad-line text-bad text-body leading-[var(--leading-body)] whitespace-pre-wrap break-words"
      >
        {message.content}
        {(detail !== null || retry) && (
          <div className="flex gap-1 mt-1.5" data-line="">
            {retry}
            {detail !== null && (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-expanded={detailsOpen}
                  onClick={() => setDetailsOpen((open) => !open)}
                >
                  {detailsOpen ? "Hide details" : "Details"}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => openProblemReport({ reason: "run_failed", detail })}
                >
                  Report problem
                </Button>
              </>
            )}
          </div>
        )}
        {detail !== null && (
          <Collapse open={detailsOpen} mode="height">
            <div className="pt-1.5">
              <CodeWell className="whitespace-pre-wrap break-words">{detail}</CodeWell>
            </div>
          </Collapse>
        )}
      </div>
    </article>
  );
});
