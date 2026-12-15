import { archiveSession, confirmArchiveChat } from "@/actions/session-archive";
import { exportSession, toggleSessionPin } from "@/actions/sessions";
import { navigateToSession } from "@/actions/navigation";
import type { SessionMenuHandlers } from "@/components/domain/session-menu/SessionContextMenu";
import { showToast } from "@/lib/toast/toast";
import { reportActionFailure } from "@/lib/format/actionFailure";

export function sessionMenuHandlers(sessionId: string): SessionMenuHandlers {
  const fail = (id: string, title: string, action: string) => (error: unknown) =>
    showToast({
      id,
      title,
      detail: reportActionFailure(action, error, {
        context: { sessionId }
      }),
      status: "failed",
      target: { kind: "session", sessionId }
    });
  return {
    open: () => void navigateToSession(sessionId),
    togglePin: () => toggleSessionPin(sessionId),
    export: (format) => {
      exportSession(sessionId, format).catch(
        fail(`export-fail:${sessionId}`, "Couldn’t export chat", "export chat")
      );
    },
    archive: () => {
      void confirmArchiveChat(sessionId).then((confirmed) =>
        confirmed
          ? archiveSession(sessionId).catch(
              fail(`archive-fail:${sessionId}`, "Couldn’t archive chat", "archive chat")
            )
          : undefined
      );
    }
  };
}
