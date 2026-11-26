import { ApprovalSections } from "@/components/layout/ApprovalCardParts";
import {
  APPROVAL_ACTION_KIND,
  APPROVAL_ALTERNATIVE,
  APPROVAL_CARD_DETAIL,
  APPROVAL_VAULT_KEY_MODE,
  EDITABLE_KIND,
  canDenyApprovalByReply
} from "@arden-hq/protocol/chat";
import { GooglePermissionIssues } from "@/components/domain/GooglePermissionIssues";
import { useState } from "react";
import { useSubscription } from "@/lib/react/useSubscription";
import { shortcutKeyList } from "@/lib/shell/shortcuts";
import { getState, setState, useStore, type ApprovalState } from "@/stores";
import {
  APPROVAL_DECISION,
  respondToApproval,
  respondToApprovalAsDraft,
  respondToApprovalForSpace,
  respondToApprovalWithEdits,
  standingGrantOf
} from "@/actions/approvals";
import { Button } from "@/components/ui/Button";
import { CardHead } from "@/components/ui/CardParts";
import { useGoogleAccountCount } from "@/features/chat/hooks/useGoogleAccountCount";
import { ApprovalDecisionRow } from "@/components/domain/ApprovalDecisionRow";
import { ApprovalPresentationDetails } from "@/components/ui/ApprovalPresentationDetails";
import { presentationSays } from "@/domain/approval/approvalFields";
import { useChatApprovals, type ChatApproval } from "./chatApprovals";
import { DestinationLink } from "@/components/domain/DestinationLink";
import {
  mailEditPatch,
  mailWordsSendable,
  mailWordsWith,
  type MailWords
} from "@/domain/approval/approvalMail";
import { MailDraftButton } from "@/features/chat/components/MailDraftButton";
import { ApprovalFileChangeDetails } from "@/components/ui/ApprovalFileChange";
import { ProseHunkDiff } from "@/components/ui/ProseHunkDiff";
import { getApprovalEditsDraft, setApprovalEditsDraft } from "@/domain/approval/approvalEdits";
import { AutomationApprovalCard } from "@/features/chat/automation/AutomationApprovalCard";
import { SiteSecretCard } from "@/features/chat/components/SiteSecretCard";
import { KeyAskCard, KeyUseCard } from "@/features/chat/components/VaultKeyCards";
import { FrameCard, PayCard } from "@/features/chat/components/VaultCardCards";
import { useCardChord } from "@/features/chat/hooks/useCardChord";
import { ApprovalMailEditor } from "./ApprovalMailEditor";
import "@/components/ui/approval-document.css";
import { Pager } from "@/components/ui/Pager";

export function ApprovalBanner({
  docked
}: {
  docked?: {
    readonly approval: ChatApproval;
    readonly shortcut: boolean;
  };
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
  const pager =
    docked === undefined && approvals.length > 1 ? (
      <Pager
        index={copyIndex}
        total={approvals.length}
        onTurn={(step) =>
          setCopyPlace((index) => (index + step + approvals.length) % approvals.length)
        }
      />
    ) : undefined;
  const card = (
    <ApprovalCard
      key={JSON.stringify([selected.runId, selected.toolId])}
      approval={selected}
      interactive={docked?.shortcut ?? true}
      keyed={docked?.shortcut ?? true}
      onDismissWith={(_reason, run) => void run()}
    />
  );
  if (docked !== undefined)
    return (
      <section className="board-approval-stack" aria-label="Approval required">
        <GooglePermissionIssues approvals={[selected]} />
        {card}
      </section>
    );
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
        {pager}
      </div>
    </section>
  );
}

function ApprovalCard({
  approval,
  interactive,
  keyed,
  onDismissWith
}: {
  approval: ChatApproval;
  interactive: boolean;
  keyed: boolean;
  onDismissWith: (reason: "approve" | "reject", run: () => void | Promise<void>) => void;
}) {
  const live = interactive;
  const from = approval.from;
  const { toolId, presentation, path, diff } = approval;
  const detail = approval.actions.detail;
  const fileChange = detail.kind === APPROVAL_CARD_DETAIL.fileChange ? detail : null;
  const previewLine = presentation || fileChange ? "" : approval.preview;
  const pagePatch = !fileChange ? diff : undefined;
  const mail = detail.kind === APPROVAL_CARD_DETAIL.mail ? detail : null;
  const isMail = mail !== null;
  const isDocument = isMail || detail.kind === APPROVAL_CARD_DETAIL.calendar;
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
  const mailPatch =
    mailEdit === null || mailWords === null ? undefined : mailEditPatch(mailEdit, mailWords);
  const mailDraftLabel =
    approval.actions.alternative.kind === APPROVAL_ALTERNATIVE.offered
      ? approval.actions.alternative.label
      : null;
  const mailDraft = mailDraftLabel !== null ? (mailEdit?.account ?? null) : null;
  const showFrom = accountCount !== 1;
  const approveChord =
    keyed &&
    live &&
    approval.actions.allows_shortcut &&
    (mailWords === null || mailWordsSendable(mailWords, mailEdit))
      ? shortcutKeyList("approveRequest")
      : undefined;
  const presentationTitle = presentation?.title ?? path;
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

  if (
    detail.kind === APPROVAL_CARD_DETAIL.vaultCardPay ||
    detail.kind === APPROVAL_CARD_DETAIL.vaultCardFrame
  ) {
    return (
      <div
        aria-hidden={!live || undefined}
        inert={!live || undefined}
        data-approval-tool-id={toolId}
        className="board-approval-card approval-card surface-panel surface-radius-md overflow-hidden"
      >
        {detail.kind === APPROVAL_CARD_DETAIL.vaultCardPay ? (
          <PayCard approval={approval} card={detail} live={live} onDismissWith={onDismissWith} />
        ) : (
          <FrameCard approval={approval} card={detail} live={live} onDismissWith={onDismissWith} />
        )}
      </div>
    );
  }

  if (detail.kind === APPROVAL_CARD_DETAIL.vaultKey) {
    const Card = detail.mode === APPROVAL_VAULT_KEY_MODE.use ? KeyUseCard : KeyAskCard;
    return (
      <div
        aria-hidden={!live || undefined}
        inert={!live || undefined}
        data-approval-tool-id={toolId}
        className="board-approval-card approval-card surface-panel surface-radius-md overflow-hidden"
      >
        <Card approval={approval} vaultKey={detail} live={live} onDismissWith={onDismissWith} />
      </div>
    );
  }

  if (detail.kind === APPROVAL_CARD_DETAIL.siteSecret) {
    return (
      <div
        aria-hidden={!live || undefined}
        inert={!live || undefined}
        data-approval-tool-id={toolId}
        className="board-approval-card surface-panel surface-radius-md overflow-hidden"
      >
        <SiteSecretCard
          approval={approval}
          secret={detail}
          live={live}
          onDismissWith={onDismissWith}
        />
      </div>
    );
  }

  if (
    detail.kind === APPROVAL_CARD_DETAIL.automation &&
    presentation !== null &&
    presentation.editable.kind !== EDITABLE_KIND.fixed
  ) {
    return (
      <div
        aria-hidden={!live || undefined}
        inert={!live || undefined}
        data-approval-tool-id={toolId}
        className="board-approval-card surface-panel surface-radius-md"
      >
        <AutomationApprovalCard
          approval={approval}
          automation={{
            fields: presentation.editable.fields,
            requested: presentation.editable.arguments
          }}
          live={live}
          onDismissWith={onDismissWith}
        />
      </div>
    );
  }

  const isCommand = detail.kind === APPROVAL_CARD_DETAIL.command;
  const action = !isCommand &&
    ((presentation && (isDocument || presentationSays(presentation))) ||
      (!presentation && fileChange) ||
      previewLine ||
      pagePatch) && (
      <ApprovalSections kind="details">
        {presentation && (
          <ApprovalPresentationDetails
            detail={detail}
            presentation={presentation}
            mailShowFrom={account ? false : showFrom}
            mailEditing={mailEditing}
          />
        )}
        {!presentation && fileChange && (
          <ApprovalFileChangeDetails change={fileChange} diff={diff ?? ""} />
        )}
        {previewLine && (
          <p
            data-plate="well"
            className="approval-card__preview font-mono text-sm text-ink-soft whitespace-pre-wrap [overflow-wrap:anywhere]"
          >
            {previewLine}
          </p>
        )}
        {pagePatch && <ProseHunkDiff patch={pagePatch} maxRows={Number.POSITIVE_INFINITY} />}
      </ApprovalSections>
    );

  const mailActions = isMail ? (
    <ApprovalDecisionRow
      approval={approval}
      context={action}
      disabled={!live}
      allowDisabled={mailWords !== null && !mailWordsSendable(mailWords, mailEdit)}
      shortcut={approveChord}
      onDecision={(decision) => {
        if (
          decision !== APPROVAL_DECISION.reject &&
          mailWords !== null &&
          !mailWordsSendable(mailWords, mailEdit)
        )
          return;
        onDismissWith(decision === APPROVAL_DECISION.reject ? "reject" : "approve", () => {
          if (decision === APPROVAL_DECISION.reject)
            return respondToApproval(toolId, false, "", "none", approval.runId);
          if (mailPatch !== undefined)
            return respondToApprovalWithEdits(toolId, mailPatch, approval.runId, {
              standing: standingGrantOf(decision)
            });
          return respondToApproval(toolId, true, "", standingGrantOf(decision), approval.runId);
        });
      }}
    >
      {mailEditing && (
        <Button variant="ghost" size="sm" disabled={!live} onClick={() => setEditorOpen(true)}>
          Edit
        </Button>
      )}
      {mailDraftLabel !== null && mailDraft !== null && mailWords !== null && (
        <MailDraftButton
          label={mailDraftLabel}
          account={mailDraft}
          tabIndex={live ? 0 : -1}
          disabled={!mailWordsSendable(mailWords, mailEdit)}
          onSave={() =>
            onDismissWith("approve", () =>
              respondToApprovalAsDraft(toolId, mailPatch, approval.runId ?? undefined)
            )
          }
        />
      )}
      {mailEdit !== null && mailPatch !== undefined && (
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
  ) : undefined;

  return (
    <div
      aria-hidden={!live || undefined}
      inert={!live || undefined}
      data-approval-tool-id={toolId}
      className={`board-approval-card approval-card surface-panel surface-radius-md overflow-hidden${isDocument ? " approval-document" : ""}`}
    >
      <div className="approval-card__heading">
        {isDocument ? (
          <CardHead source={isMail ? "Email draft" : presentationTitle} trail={account} />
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
      {mailActions}

      {!isMail && (
        <ApprovalDecisionRow
          approval={approval}
          disabled={!live}
          context={
            isCommand && presentation ? (
              <ApprovalPresentationDetails detail={detail} presentation={presentation} />
            ) : (
              action
            )
          }
          shortcut={approveChord}
          onDecision={(decision) =>
            onDismissWith(decision === APPROVAL_DECISION.reject ? "reject" : "approve", () =>
              decision === APPROVAL_DECISION.allowForSpace
                ? respondToApprovalForSpace(toolId, approval.runId ?? undefined)
                : respondToApproval(
                    toolId,
                    decision !== APPROVAL_DECISION.reject,
                    "",
                    standingGrantOf(decision),
                    approval.runId
                  )
            )
          }
        />
      )}
      {editorOpen && mail && presentation && mailEditing && (
        <ApprovalMailEditor
          mail={mail}
          attachments={presentation.attachments}
          editing={mailEditing}
          onClose={() => setEditorOpen(false)}
        />
      )}
    </div>
  );
}
