import { useRef, useState, type ComponentProps } from "react";
import {
  APPROVAL_ACTION_KIND,
  APPROVAL_ALTERNATIVE,
  APPROVAL_CARD_DETAIL,
  APPROVAL_VAULT_KEY_MODE,
  EDITABLE_KIND,
  canDenyApprovalByReply
} from "@arden-hq/protocol/chat";
import { appendError } from "@/actions/_shared";
import {
  APPROVAL_DECISION,
  respondToApproval,
  respondToApprovalAsDraft,
  respondToApprovalWithEdits,
  standingGrantOf
} from "@/actions/approvals";
import { allowDrafts } from "@/actions/gmailDrafts";
import { ApprovalDecisionRow } from "@/components/domain/ApprovalDecisionRow";
import { DestinationLink } from "@/components/domain/DestinationLink";
import { GooglePermissionIssues } from "@/components/domain/GooglePermissionIssues";
import { ApprovalSections } from "@/components/layout/ApprovalCardParts";
import { ApprovalFileChangeDetails } from "@/components/ui/ApprovalFileChange";
import { ApprovalMailDetails } from "@/components/ui/ApprovalMail";
import { ApprovalPresentationDetails } from "@/components/ui/ApprovalPresentationDetails";
import { Button } from "@/components/ui/Button";
import { CardFoot, CardHead } from "@/components/ui/CardParts";
import { Dialog } from "@/components/ui/Dialog";
import { Pager } from "@/components/ui/Pager";
import { ProseHunkDiff } from "@/components/ui/ProseHunkDiff";
import { getApprovalEditsDraft, setApprovalEditsDraft } from "@/domain/approval/approvalEdits";
import { presentationSays } from "@/domain/approval/approvalFields";
import {
  mailEditPatch,
  mailWordsSendable,
  mailWordsWith,
  type MailWords
} from "@/domain/approval/approvalMail";
import { GooglePermissionIssue } from "@/domain/approval/googleConsent";
import { AutomationApprovalCard } from "@/features/chat/automation/AutomationApprovalCard";
import { SiteSecretCard } from "@/features/chat/components/SiteSecretCard";
import { FrameCard, PayCard } from "@/features/chat/components/VaultCardCards";
import { KeyAskCard, KeyUseCard } from "@/features/chat/components/VaultKeyCards";
import { useCardChord } from "@/features/chat/hooks/useCardChord";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { useOnMount } from "@/lib/react/useOnMount";
import { useSubscription } from "@/lib/react/useSubscription";
import { shortcutKeyList } from "@/lib/shell/shortcuts";
import { getState, setState, useStore, type ApprovalState } from "@/stores";
import {
  dismissApprovalDecision,
  useChatApprovals,
  useGoogleAccountCount,
  type ApprovalDismiss,
  type ChatApproval
} from "./chatApprovals";

export function ApprovalBanner({
  docked
}: {
  docked?: { readonly approval: ChatApproval; readonly shortcut: boolean };
}): React.JSX.Element | null {
  const approvals = useChatApprovals();
  const [copyPlace, setCopyPlace] = useState(0);
  const copyIndex = Math.min(copyPlace, approvals.length - 1);
  const selected = docked?.approval ?? approvals[copyIndex];
  const visibleSessionId = useStore((state) => state.currentSessionId);
  const visibleRunId =
    docked?.shortcut === false ||
    selected === undefined ||
    !canDenyApprovalByReply({ action: selected.action })
      ? undefined
      : (selected.runId ?? undefined);
  const visibleToolId = selected?.toolId;
  useSubscription(() => {
    if (visibleRunId === undefined || visibleToolId === undefined || visibleSessionId === null)
      return;
    const address = { sessionId: visibleSessionId, runId: visibleRunId, toolId: visibleToolId };
    setState({ visibleApproval: address });
    return () => {
      const visible = getState().visibleApproval;
      if (
        visible?.sessionId === address.sessionId &&
        visible.runId === address.runId &&
        visible.toolId === address.toolId
      )
        setState({ visibleApproval: null });
    };
  }, [visibleSessionId, visibleRunId, visibleToolId]);

  const frontEdits = (approval: ApprovalState) =>
    approval.actions.editable ? getApprovalEditsDraft(approval.toolId) : undefined;
  useCardChord(
    "approval",
    selected === undefined
      ? undefined
      : JSON.stringify([selected.runId, selected.toolId, docked?.shortcut !== false]),
    () => {
      if (selected === undefined) return "absent";
      if (!selected.actions.allows_shortcut || docked?.shortcut === false) return "blocked";
      const mailEdit =
        selected.actions.detail.kind === APPROVAL_CARD_DETAIL.mail && selected.actions.editable
          ? selected.actions.detail.edit
          : null;
      return mailEdit === null ||
        mailWordsSendable(mailWordsWith(mailEdit, frontEdits(selected)), mailEdit)
        ? "ready"
        : "blocked";
    },
    () => {
      if (selected === undefined) return;
      const edits = frontEdits(selected);
      void (edits === undefined
        ? respondToApproval(selected.toolId, true, "", "none", selected.runId)
        : respondToApprovalWithEdits(selected.toolId, edits, selected.runId));
    }
  );

  if (selected === undefined) return null;
  const card = (
    <ApprovalCard
      key={JSON.stringify([selected.runId, selected.toolId])}
      approval={selected}
      live={docked?.shortcut ?? true}
      onDismissWith={(_reason, run) => void run()}
    />
  );
  if (docked !== undefined) {
    return (
      <section className="board-approval-stack" aria-label="Approval required">
        <GooglePermissionIssues approvals={[selected]} />
        {card}
      </section>
    );
  }
  return (
    <section
      className="board-approval-stack"
      data-standalone=""
      aria-label={
        selected.actions.kind === APPROVAL_ACTION_KIND.outcome
          ? "Tool outcome confirmation required"
          : "Approval required"
      }
    >
      <div className="board-approval-stack__lane reading-column">
        <GooglePermissionIssues approvals={[selected]} />
        {card}
        {approvals.length > 1 && (
          <Pager
            index={copyIndex}
            total={approvals.length}
            onTurn={(step) =>
              setCopyPlace((index) => (index + step + approvals.length) % approvals.length)
            }
          />
        )}
      </div>
    </section>
  );
}

function ApprovalCard({
  approval,
  live,
  onDismissWith
}: {
  approval: ChatApproval;
  live: boolean;
  onDismissWith: ApprovalDismiss;
}) {
  const { toolId, presentation, path, diff, from } = approval;
  const detail = approval.actions.detail;
  const isMail = detail.kind === APPROVAL_CARD_DETAIL.mail;
  const isDocument = isMail || detail.kind === APPROVAL_CARD_DETAIL.calendar;
  const mail = isMail ? detail : null;
  const [editorOpen, setEditorOpen] = useState(false);
  const accountCount = useGoogleAccountCount(isMail);
  const mailEdit = approval.actions.editable ? (mail?.edit ?? null) : null;
  const [mailWords, setMailWordsState] = useState<MailWords | null>(() =>
    mailEdit === null ? null : mailWordsWith(mailEdit, getApprovalEditsDraft(toolId))
  );
  const setMailWords = (words: MailWords) => {
    setMailWordsState(words);
    if (mailEdit !== null) setApprovalEditsDraft(toolId, mailEditPatch(mailEdit, words));
  };

  const wrap = (className: string, body: React.ReactNode) => (
    <div
      aria-hidden={!live || undefined}
      inert={!live || undefined}
      data-approval-tool-id={toolId}
      className={`board-approval-card surface-panel surface-radius-md ${className}`}
    >
      {body}
    </div>
  );

  if (detail.kind === APPROVAL_CARD_DETAIL.vaultCardPay) {
    return wrap(
      "approval-card overflow-hidden",
      <PayCard approval={approval} card={detail} live={live} onDismissWith={onDismissWith} />
    );
  }
  if (detail.kind === APPROVAL_CARD_DETAIL.vaultCardFrame) {
    return wrap(
      "approval-card overflow-hidden",
      <FrameCard approval={approval} card={detail} live={live} onDismissWith={onDismissWith} />
    );
  }
  if (detail.kind === APPROVAL_CARD_DETAIL.vaultKey) {
    const Card = detail.mode === APPROVAL_VAULT_KEY_MODE.use ? KeyUseCard : KeyAskCard;
    return wrap(
      "approval-card overflow-hidden",
      <Card approval={approval} vaultKey={detail} live={live} onDismissWith={onDismissWith} />
    );
  }
  if (detail.kind === APPROVAL_CARD_DETAIL.siteSecret) {
    return wrap(
      "overflow-hidden",
      <SiteSecretCard
        approval={approval}
        secret={detail}
        live={live}
        onDismissWith={onDismissWith}
      />
    );
  }
  if (
    detail.kind === APPROVAL_CARD_DETAIL.automation &&
    presentation !== null &&
    presentation.editable.kind !== EDITABLE_KIND.fixed
  ) {
    return wrap(
      "",
      <AutomationApprovalCard
        approval={approval}
        automation={{
          fields: presentation.editable.fields,
          requested: presentation.editable.arguments
        }}
        live={live}
        onDismissWith={onDismissWith}
      />
    );
  }

  const fileChange = detail.kind === APPROVAL_CARD_DETAIL.fileChange ? detail : null;
  const previewLine = presentation || fileChange ? "" : approval.preview;
  const pagePatch = !fileChange ? diff : undefined;
  const mailPatch =
    mailEdit === null || mailWords === null ? undefined : mailEditPatch(mailEdit, mailWords);
  const mailDraftLabel =
    approval.actions.alternative.kind === APPROVAL_ALTERNATIVE.offered
      ? approval.actions.alternative.label
      : null;
  const mailDraft = mailDraftLabel !== null ? (mailEdit?.account ?? null) : null;
  const mailCanSend = mailWords === null || mailWordsSendable(mailWords, mailEdit);
  const approveChord =
    live && approval.actions.allows_shortcut && mailCanSend
      ? shortcutKeyList("approveRequest")
      : undefined;
  let account: string | undefined;
  if (detail.kind === APPROVAL_CARD_DETAIL.mail) account = detail.from;
  else if (detail.kind === APPROVAL_CARD_DETAIL.calendar) account = detail.account ?? undefined;
  const mailEditing =
    mailEdit === null || mailWords === null
      ? undefined
      : {
          fields: mailEdit.fields,
          words: mailWords,
          onChange: setMailWords,
          tabIndex: live ? 0 : -1
        };
  const isCommand = detail.kind === APPROVAL_CARD_DETAIL.command;
  const details = !isCommand &&
    ((presentation && (isDocument || presentationSays(presentation))) ||
      (!presentation && fileChange) ||
      previewLine ||
      pagePatch) && (
      <ApprovalSections kind="details">
        {presentation && (
          <ApprovalPresentationDetails
            detail={detail}
            presentation={presentation}
            mailShowFrom={account ? false : accountCount !== 1}
            mailEditing={mailEditing}
          />
        )}
        {!presentation && fileChange && (
          <ApprovalFileChangeDetails change={fileChange} diff={diff ?? ""} />
        )}
        {previewLine && (
          <p
            data-plate="well"
            className="approval-card__preview font-mono text-fixed-label leading-[calc(1.25/0.875)] text-ink-soft whitespace-pre-wrap [overflow-wrap:anywhere]"
          >
            {previewLine}
          </p>
        )}
        {pagePatch && <ProseHunkDiff patch={pagePatch} maxRows={Number.POSITIVE_INFINITY} />}
      </ApprovalSections>
    );

  return wrap(
    `approval-card overflow-hidden${isDocument ? " approval-document" : ""}`,
    <>
      <div className="approval-card__heading">
        {isDocument ? (
          <CardHead
            source={isMail ? "Email draft" : (presentation?.title ?? path)}
            trail={account}
          />
        ) : (
          <CardHead
            title={<h3 className="chat-card-title text-ink">{approval.actions.headline}</h3>}
          />
        )}
        {from && (
          <p className="approval-card__from">
            From{" "}
            {from.destination === undefined ? (
              from.name
            ) : (
              <DestinationLink destinationRef={from.destination}>{from.name}</DestinationLink>
            )}
          </p>
        )}
      </div>
      <ApprovalDecisionRow
        approval={approval}
        disabled={!live}
        allowDisabled={isMail && !mailCanSend}
        context={
          isCommand && presentation ? (
            <ApprovalPresentationDetails detail={detail} presentation={presentation} />
          ) : (
            details
          )
        }
        shortcut={approveChord}
        onDecision={(decision) => {
          if (isMail) {
            if (decision !== APPROVAL_DECISION.reject && !mailCanSend) return;
            onDismissWith(decision === APPROVAL_DECISION.reject ? "reject" : "approve", () => {
              if (decision === APPROVAL_DECISION.reject)
                return respondToApproval(toolId, false, "", "none", approval.runId);
              if (mailPatch !== undefined)
                return respondToApprovalWithEdits(toolId, mailPatch, approval.runId, {
                  standing: standingGrantOf(decision)
                });
              return respondToApproval(toolId, true, "", standingGrantOf(decision), approval.runId);
            });
            return;
          }
          dismissApprovalDecision(approval, decision, onDismissWith);
        }}
      >
        {isMail && mailEditing && (
          <Button variant="ghost" size="sm" disabled={!live} onClick={() => setEditorOpen(true)}>
            Edit
          </Button>
        )}
        {isMail && mailDraftLabel !== null && mailDraft !== null && mailWords !== null && (
          <MailDraftButton
            label={mailDraftLabel}
            account={mailDraft}
            tabIndex={live ? 0 : -1}
            disabled={!mailCanSend}
            onSave={() =>
              onDismissWith("approve", () =>
                respondToApprovalAsDraft(toolId, mailPatch, approval.runId ?? undefined)
              )
            }
          />
        )}
        {isMail && mailEdit !== null && mailPatch !== undefined && (
          <Button
            variant="ghost"
            size="sm"
            tabIndex={live ? 0 : -1}
            onClick={() =>
              setMailWords({
                subject: mailEdit.subject,
                body: mailEdit.body,
                omit_attachments: mailEdit.omit_attachments
              })
            }
          >
            Undo edits
          </Button>
        )}
      </ApprovalDecisionRow>
      {editorOpen && mail && presentation && mailEditing && (
        <ApprovalMailEditor
          mail={mail}
          attachments={presentation.attachments}
          editing={mailEditing}
          onClose={() => setEditorOpen(false)}
        />
      )}
    </>
  );
}

function MailDraftButton({
  label,
  account,
  tabIndex,
  disabled,
  onSave
}: {
  label: string;
  account: string;
  tabIndex: number;
  disabled: boolean;
  onSave: () => void;
}) {
  const [phase, setPhase] = useState<"idle" | "saving" | "consent">("idle");
  const running = useRef<AbortController | null>(null);
  useOnMount(() => () => running.current?.abort());
  const save = () => {
    const controller = new AbortController();
    running.current = controller;
    setPhase("saving");
    void allowDrafts(account, controller.signal, () => setPhase("consent")).then(
      () => {
        if (controller.signal.aborted) return;
        setPhase("idle");
        onSave();
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setPhase("idle");
        if (error instanceof GooglePermissionIssue) return;
        appendError(reportActionFailure("save mail draft", error));
      }
    );
  };
  let buttonLabel = label;
  if (phase === "consent") buttonLabel = "Waiting for Google…";
  else if (phase === "saving") buttonLabel = "Saving…";
  return (
    <Button
      variant="ghost"
      size="sm"
      tabIndex={tabIndex}
      disabled={disabled || phase !== "idle"}
      onClick={save}
    >
      {buttonLabel}
    </Button>
  );
}

function ApprovalMailEditor({
  mail,
  attachments,
  editing,
  onClose
}: {
  mail: ComponentProps<typeof ApprovalMailDetails>["mail"];
  attachments: ComponentProps<typeof ApprovalMailDetails>["attachments"];
  editing: NonNullable<ComponentProps<typeof ApprovalMailDetails>["editing"]>;
  onClose: () => void;
}) {
  const [words, setWords] = useState(editing.words);
  return (
    <Dialog
      open
      onClose={onClose}
      size="md"
      header={{ title: "Edit email" }}
      footer={
        <CardFoot
          end={
            <>
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={!mailWordsSendable(words, mail.edit)}
                onClick={() => {
                  editing.onChange(words);
                  onClose();
                }}
              >
                Save changes
              </Button>
            </>
          }
        />
      }
    >
      <div className="approval-document approval-document--editor">
        <ApprovalMailDetails
          mail={mail}
          attachments={attachments}
          showFrom
          editing={{ ...editing, words, onChange: setWords }}
        />
      </div>
    </Dialog>
  );
}
