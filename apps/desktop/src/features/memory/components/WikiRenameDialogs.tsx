import {
  WikiRenameRequestSheet,
  WikiRenameApprovalSheet
} from "@/features/memory/components/WikiRenameSheets";
import type { WikiRenameApproval } from "@arden-hq/protocol/wiki";
import { useState, type ReactNode } from "react";

export type RenameDraft = {
  pageId: string;
  oldPath: string;
  oldTitle: string;
  expectedVersion: string;
  expectedHead: string;
};

function useLastDefined<T>(value: T | null): T | null {
  const [held, setHeld] = useState<T | null>(value);
  if (value !== null && value !== held) setHeld(value);
  return value ?? held;
}

export function WikiRenameDialogs({
  approval,
  draft,
  pending,
  reconciliationRequired,
  error,
  onAccept,
  onReject,
  onCancel,
  onRequest,
  onReconcile
}: {
  approval: WikiRenameApproval | null;
  draft: RenameDraft | null;
  pending: boolean;
  reconciliationRequired: boolean;
  error: string | null;
  onAccept: (approvalId: string) => void;
  onReject: (approvalId: string) => void;
  onCancel: () => void;
  onRequest: Parameters<typeof WikiRenameRequestSheet>[0]["onRequest"];
  onReconcile: () => void;
}): ReactNode {
  const shownApproval = useLastDefined(approval);
  const shownDraft = useLastDefined(draft);
  return (
    <>
      {shownApproval && (
        <WikiRenameApprovalSheet
          open={approval !== null}
          approval={shownApproval}
          pending={pending}
          error={error}
          onAccept={onAccept}
          onReject={onReject}
        />
      )}
      {shownDraft && (
        <WikiRenameRequestSheet
          open={approval === null && draft !== null}
          draft={shownDraft}
          pending={pending}
          reconciliationRequired={reconciliationRequired}
          error={error}
          onCancel={onCancel}
          onRequest={onRequest}
          onReconcile={onReconcile}
        />
      )}
    </>
  );
}
