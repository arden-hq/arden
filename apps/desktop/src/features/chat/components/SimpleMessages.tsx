import "@/components/layout/transcript.css";
import { memo, useState } from "react";
import clsx from "clsx";
import { Marker, MarkerContent } from "@/components/ui/Marker";
import { Button } from "@/components/ui/Button";
import { CodeWell } from "@/components/ui/CodeWell";
import { Collapse } from "@/components/ui/Collapse";
import { Flag } from "@/components/icons";
import { openProblemReport } from "@/lib/desktop/serviceScreen";
import { retryFailedTurn, useCanRetryFailedTurn } from "@/features/chat/lib/failedTurnRetry";
import {
  SOURCE_FOCUS_CLASS,
  entryAnimation,
  useMessage,
  useRoleMessage,
  useSourceFocused
} from "@/features/chat/lib/messageShared";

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
  const message = useRoleMessage(id, "error");
  const sourceFocused = useSourceFocused(id);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const canRetry = useCanRetryFailedTurn(id);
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
        className="board-error-message__card chat-card bg-bad-soft border border-bad-line text-bad text-base leading-[var(--leading-body)] whitespace-pre-wrap break-words"
      >
        {message.content}
        {detail === undefined && retry && (
          <div className="board-error-message__actions" data-line="">
            {retry}
          </div>
        )}
        {detail !== undefined && (
          <>
            <div className="board-error-message__actions" data-line="">
              {retry}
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
                leadingIcon={Flag}
                onClick={() => openProblemReport({ reason: "run_failed", detail })}
              >
                Report problem
              </Button>
            </div>
            <Collapse open={detailsOpen} mode="height">
              {/* Spacing is padding inside the collapse: a margin falls
                  outside the height it measures and clips the well. */}
              <div className="board-error-message__detail-slot">
                <CodeWell className="board-error-message__detail">{detail}</CodeWell>
              </div>
            </Collapse>
          </>
        )}
      </div>
    </article>
  );
});
