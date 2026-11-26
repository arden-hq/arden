import { useState } from "react";
import { renameSession } from "@/actions/sessions";
import { InlineEditField } from "@/components/ui/InlineEditField";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { showNotice } from "@/lib/toast/toast";

export function SessionRenameField({
  sessionId,
  name,
  onDone
}: {
  sessionId: string;
  name: string | null;
  onDone: () => void;
}): React.JSX.Element {
  const [draft, setDraft] = useState(name ?? "");

  async function commitRename() {
    const trimmed = draft.trim();
    onDone();
    if (!trimmed || trimmed === (name ?? "")) return;
    try {
      await renameSession(sessionId, trimmed);
    } catch (error) {
      showNotice(
        {
          title: "Couldn’t rename the chat",
          detail: reportActionFailure("rename chat", error, { context: { sessionId } }),
          status: { word: "failed", tone: "danger" }
        },
        `rename-fail:${sessionId}`
      );
    }
  }

  return (
    <InlineEditField
      label="Chat name"
      value={draft}
      onChange={setDraft}
      onCommit={() => void commitRename()}
      onCancel={onDone}
      selectOnMount
    />
  );
}
