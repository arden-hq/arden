import { useState } from "react";
import {
  APPROVAL_ACTION_KIND,
  APPROVAL_CARD_DETAIL,
  APPROVAL_VAULT_KEY_MODE,
  EDITABLE_KIND,
  canDenyApprovalByReply
} from "@arden-hq/protocol/chat";
import { APPROVAL_DECISION, answerApprovalCard } from "@/actions/approvals";
import { InlineError } from "@/components/ui/InlineError";
import { ApprovalMailEditor } from "@/components/ui/ApprovalMail";
import { ApprovalDecisionRow } from "@/components/domain/ApprovalDecisionRow";
import { ApprovalContext } from "@/components/domain/ApprovalContext";
import { approvalHasContext } from "@/domain/approval/approvalContext";
import { DestinationLink } from "@/components/domain/DestinationLink";
import { GooglePermissionIssues } from "@/components/domain/GooglePermissionIssues";
import { Button } from "@/components/ui/Button";
import { CardHead } from "@/components/ui/CardParts";
import { Pager } from "@/components/ui/Pager";
import {
  approvalKey,
  getApprovalEditsDraft,
  setApprovalEditsDraft,
  useApprovalSubmissions
} from "@/domain/approval/approvalEdits";
import {
  mailEditPatch,
  mailWordsSendable,
  mailWordsWith,
  type MailWords
} from "@/domain/approval/approvalMail";
import { AutomationApprovalCard } from "@/features/chat/automation/AutomationApprovalCard";
import { SiteSecretCard } from "@/features/chat/components/SiteSecretCard";
import { FrameCard, PayCard } from "@/features/chat/components/VaultCardCards";
import { KeyAskCard, KeyUseCard } from "@/features/chat/components/VaultKeyCards";
import { useCardChord } from "@/features/chat/hooks/useCardChord";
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
  const visibleAskedAt = selected?.askedAt;
  const submission = useApprovalSubmissions((state) =>
    selected === undefined ? undefined : state.get(approvalKey(selected))
  );
  const busy = submission?.kind === "busy";
  useSubscription(() => {
    if (
      visibleRunId === undefined ||
      visibleToolId === undefined ||
      visibleSessionId === null ||
      visibleAskedAt == null ||
      busy
    )
      return;
    const address = {
      sessionId: visibleSessionId,
      runId: visibleRunId,
      toolId: visibleToolId,
      askedAt: visibleAskedAt
    };
    setState({ visibleApproval: address });
    return () => {
      const visible = getState().visibleApproval;
      if (
        visible?.sessionId === address.sessionId &&
        visible.runId === address.runId &&
        visible.toolId === address.toolId &&
        visible.askedAt === address.askedAt
      )
        setState({ visibleApproval: null });
    };
  }, [visibleSessionId, visibleRunId, visibleToolId, visibleAskedAt, busy]);

  const frontEdits = (approval: ApprovalState) =>
    approval.actions.editable ? getApprovalEditsDraft(approval) : undefined;
  useCardChord(
    "approval",
    selected === undefined
      ? undefined
      : JSON.stringify([approvalKey(selected), docked?.shortcut !== false, busy]),
    () => {
      if (selected === undefined) return "absent";
      if (busy || !selected.actions.allows_shortcut || docked?.shortcut === false) return "blocked";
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
      void answerApprovalCard(selected, APPROVAL_DECISION.approve, frontEdits(selected));
    }
  );

  if (selected === undefined) return null;
  const card = (
    <ApprovalCard
      key={approvalKey(selected)}
      approval={selected}
      live={(docked?.shortcut ?? true) && !busy}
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
  const { toolId, presentation, path, from } = approval;
  const submission = useApprovalSubmissions((state) => state.get(approvalKey(approval)));
  const detail = approval.actions.detail;
  const isMail = detail.kind === APPROVAL_CARD_DETAIL.mail;
  const isDocument = isMail || detail.kind === APPROVAL_CARD_DETAIL.calendar;
  const mail = isMail ? detail : null;
  const [editorOpen, setEditorOpen] = useState(false);
  const accountCount = useGoogleAccountCount(isMail);
  const mailEdit = approval.actions.editable ? (mail?.edit ?? null) : null;
  const [mailWords, setMailWordsState] = useState<MailWords | null>(() =>
    mailEdit === null ? null : mailWordsWith(mailEdit, getApprovalEditsDraft(approval))
  );
  const setMailWords = (words: MailWords) => {
    setMailWordsState(words);
    if (mailEdit !== null) setApprovalEditsDraft(approval, mailEditPatch(mailEdit, words));
  };

  const wrap = (className: string, body: React.ReactNode) => (
    <div
      aria-hidden={!live || undefined}
      inert={!live || undefined}
      data-approval-tool-id={toolId}
      className={`board-approval-card surface-panel surface-radius-md ${className}`}
    >
      {body}
      {submission?.kind === "error" && <InlineError>{submission.message}</InlineError>}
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

  const mailPatch =
    mailEdit === null || mailWords === null ? undefined : mailEditPatch(mailEdit, mailWords);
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
  const context = approvalHasContext(approval) ? (
    <ApprovalContext
      approval={approval}
      mailShowFrom={account ? false : accountCount !== 1}
      mailEditing={mailEditing}
    />
  ) : undefined;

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
        onAlternative={
          isMail
            ? (decision) =>
                onDismissWith("approve", () => answerApprovalCard(approval, decision, mailPatch))
            : undefined
        }
        context={context}
        shortcut={approveChord}
        onDecision={(decision) => {
          if (isMail) {
            if (decision !== APPROVAL_DECISION.reject && !mailCanSend) return;
            onDismissWith(decision === APPROVAL_DECISION.reject ? "reject" : "approve", () =>
              answerApprovalCard(approval, decision, mailPatch)
            );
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
