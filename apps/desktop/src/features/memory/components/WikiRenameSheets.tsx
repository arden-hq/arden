import { Stack } from "@/components/layout/Layout";
import { useMutationState } from "@/hooks/useMutationState";
import { DECISION_WORD } from "@arden-hq/protocol/permissions";
import { ApprovalDecisionRow } from "@/components/domain/ApprovalDecisionRow";
import { useEffect, useRef, useState } from "react";
import { Fact, FactList } from "@/components/ui/FactList";
import { Input } from "@/components/ui/Input";
import { InlineError } from "@/components/ui/InlineError";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { StatusMark } from "@/components/ui/StatusMark";
import type { StatusTone } from "@/lib/theme/statusTone";
import { utcStamp } from "@arden-hq/std/time";
import type { WikiRenameApproval } from "@/api/wiki";
import type { RenameDraft } from "@/features/memory/components/WikiRenameDialogs";

const RENAME_FORM_ID = "wiki-rename-form";

const STATUS_WORDS: Record<WikiRenameApproval["status"], { word: string; tone: StatusTone }> = {
  pending: { word: "Pending", tone: "warn" },
  applying: { word: "Applying", tone: "accent" },
  accepted: { word: DECISION_WORD.allowed, tone: "ok" },
  rejected: { word: DECISION_WORD.denied, tone: "neutral" }
};

function Arrow() {
  return (
    <span className="wiki-rename-sheet__arrow" aria-hidden>
      →
    </span>
  );
}

export function WikiRenameRequestSheet({
  open,
  draft,
  pending,
  reconciliationRequired,
  error,
  onCancel,
  onRequest,
  onReconcile
}: {
  open: boolean;
  draft: RenameDraft;
  pending: boolean;
  reconciliationRequired: boolean;
  error: string | null;
  onCancel: () => void;
  onRequest: (input: {
    pageId: string;
    newPath: string;
    newTitle: string;
    expectedVersion: string;
    expectedHead: string;
  }) => void;
  onReconcile: () => void;
}) {
  const titleRef = useRef<HTMLInputElement>(null);
  const pathRef = useRef<HTMLInputElement>(null);
  const reconcileActionRef = useRef<HTMLButtonElement>(null);
  const { error: validationError, fail: setValidationError } = useMutationState();
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setValidationError(null);
  }

  useEffect(() => {
    if (pending || !open) return;
    const target = reconciliationRequired ? reconcileActionRef.current : titleRef.current;
    target?.focus({ preventScroll: true });
  }, [draft.pageId, open, pending, reconciliationRequired]);

  return (
    <Dialog
      open={open}
      onClose={onCancel}
      size="md"
      disableEscape={pending || reconciliationRequired}
      ariaLabel={`Rename ${draft.oldTitle}`}
      header={{ title: "Rename page" }}
      footer={
        <>
          <Button variant="quiet" disabled={pending || reconciliationRequired} onClick={onCancel}>
            Cancel
          </Button>
          {reconciliationRequired ? (
            <Button
              ref={reconcileActionRef}
              variant="primary"
              disabled={pending}
              onClick={onReconcile}
            >
              {pending ? "Checking…" : "Check request status"}
            </Button>
          ) : (
            <Button variant="primary" type="submit" form={RENAME_FORM_ID} disabled={pending}>
              {pending ? "Requesting…" : "Request rename"}
            </Button>
          )}
        </>
      }
    >
      <form
        id={RENAME_FORM_ID}
        data-wiki-rename-draft
        onSubmit={(event) => {
          event.preventDefault();
          const values = new FormData(event.currentTarget);
          const newTitle = String(values.get("title") ?? "").trim();
          const newPath = String(values.get("path") ?? "").trim();
          if (newPath === draft.oldPath) {
            setValidationError("Choose a new path.");
            pathRef.current?.focus({ preventScroll: true });
            return;
          }
          setValidationError(null);
          onRequest({
            pageId: draft.pageId,
            newPath,
            newTitle,
            expectedVersion: draft.expectedVersion,
            expectedHead: draft.expectedHead
          });
        }}
      >
        <Stack gap="lg">
          <Input
            label="New title"
            ref={titleRef}
            name="title"
            defaultValue={draft.oldTitle}
            disabled={pending || reconciliationRequired}
            required
          />
          <Input
            label="New path"
            ref={pathRef}
            name="path"
            defaultValue={draft.oldPath}
            spellCheck={false}
            disabled={pending || reconciliationRequired}
            required
            aria-invalid={validationError ? true : undefined}
            aria-describedby={validationError ? "wiki-rename-validation" : undefined}
            onInput={() => setValidationError(null)}
          />
          <p className="wiki-rename-sheet__current">
            Current path: <code>{draft.oldPath}</code>
          </p>
          {(validationError ?? error) && (
            <InlineError id="wiki-rename-validation">{validationError ?? error}</InlineError>
          )}
        </Stack>
      </form>
    </Dialog>
  );
}

export function WikiRenameApprovalSheet({
  open,
  approval,
  pending,
  error,
  onAccept,
  onReject
}: {
  open: boolean;
  approval: WikiRenameApproval;
  pending: boolean;
  error: string | null;
  onAccept: (approvalId: string) => void;
  onReject: (approvalId: string) => void;
}) {
  const actionRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (pending || !open) return;
    actionRef.current?.focus({ preventScroll: true });
  }, [approval.approvalId, approval.status, open, pending]);

  return (
    <Dialog
      open={open}
      onClose={() => {}}
      size="md"
      disableEscape
      ariaLabel={`Review rename from ${approval.oldPath} to ${approval.newPath}`}
      header={{ title: "Review page rename" }}
      footer={
        approval.status === "applying" ? (
          <Button
            ref={actionRef}
            variant="primary"
            disabled={pending}
            onClick={() => onAccept(approval.approvalId)}
          >
            {pending ? "Applying…" : "Retry rename"}
          </Button>
        ) : (
          <ApprovalDecisionRow
            renamePermission={{ approvalId: approval.approvalId }}
            focusDecision="reject"
            disabled={pending}
            onDecision={(decision) => {
              if (decision === "approve") onAccept(approval.approvalId);
              if (decision === "reject") onReject(approval.approvalId);
            }}
          />
        )
      }
    >
      <div data-wiki-rename-approval>
        <Stack gap="lg">
          <p role="status" aria-live="polite" className="sr-only">
            Rename approval {approval.status}: {approval.oldPath} to {approval.newPath}
          </p>
          <FactList>
            <Fact label="Title">
              {approval.oldTitle} <Arrow /> {approval.newTitle}
            </Fact>
            <Fact label="Path">
              <code>{approval.oldPath}</code> <Arrow /> <code>{approval.newPath}</code>
            </Fact>
            <Fact label="Affected">
              {approval.linkCount} links across {approval.pageCount} pages
            </Fact>
            <Fact label="Status">
              <StatusMark kind="word" tone={STATUS_WORDS[approval.status].tone}>
                {STATUS_WORDS[approval.status].word}
              </StatusMark>
            </Fact>
            <Fact label="Created">{utcStamp(approval.createdAt)}</Fact>
            <Fact label="Reason">{approval.resolution ?? "No reason recorded"}</Fact>
          </FactList>
          {error && <InlineError>{error}</InlineError>}
        </Stack>
      </div>
    </Dialog>
  );
}
