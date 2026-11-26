import { ApprovalSections } from "@/components/layout/ApprovalCardParts";
import {
  APPROVAL_ACTION_KIND,
  APPROVAL_ALTERNATIVE,
  canDenyApprovalByReply
} from "@arden-hq/protocol/chat";
import { GooglePermissionIssues } from "@/components/domain/GooglePermissionIssues";
import { useMemo, useState } from "react";
import { useSubscription } from "@/lib/react/useSubscription";
import { shortcutKeyList } from "@/lib/shell/shortcuts";
import { getState, setState, useStore, type ApprovalState } from "@/stores";
import {
  respondToApproval,
  respondToApprovalAsDraft,
  respondToApprovalForSpace,
  respondToApprovalWithEdits
} from "@/actions/approvals";
import { Button } from "@/components/ui/Button";
import { CardHead } from "@/components/ui/CardParts";
import { useGoogleAccountCount } from "@/features/chat/hooks/useGoogleAccountCount";
import { standingGrantOf, APPROVAL_DECISION } from "@/domain/approval/approvalDecision";
import { ApprovalDecisionRow } from "@/components/domain/ApprovalDecisionRow";
import { ApprovalPresentationDetails } from "@/components/ui/ApprovalPresentationDetails";
import { readCommandApproval } from "@/domain/approval/approvalCommand";
import { useChatApprovals, type ChatApproval } from "./chatApprovals";
import { DestinationLink } from "@/components/domain/DestinationLink";
import {
  mailApprovalSendable,
  mailEditPatch,
  mailWordsSendable,
  mailWordsWith,
  readMailApproval,
  type MailWords
} from "@/domain/approval/approvalMail";
import { MailDraftButton } from "@/features/chat/components/MailDraftButton";
import { readFileChangeApproval } from "@/domain/approval/approvalFileChange";
import { ApprovalFileChangeDetails } from "@/components/ui/ApprovalFileChange";
import { ProseHunkDiff } from "@/components/ui/ProseHunkDiff";
import { approvalHeadline, presentationSays } from "@/domain/approval/approvalVerbs";
import { getApprovalEditsDraft, setApprovalEditsDraft } from "@/domain/approval/approvalEdits";
import { readAutomationApproval } from "@/domain/approval/automationApproval";
import { AutomationApprovalCard } from "@/features/chat/automation/AutomationApprovalCard";
import { readSiteSecretApproval } from "@/domain/approval/siteSecretApproval";
import { SiteSecretCard } from "@/features/chat/components/SiteSecretCard";
import { readVaultKeyApproval, VAULT_KEY_APPROVAL_KIND } from "@/domain/approval/vaultKeyApproval";
import { KeyAskCard, KeyUseCard } from "@/features/chat/components/VaultKeyCards";
import {
  readVaultCardApproval,
  VAULT_CARD_APPROVAL_KIND
} from "@/domain/approval/vaultCardApproval";
import { FrameCard, PayCard } from "@/features/chat/components/VaultCardCards";
import { useCardChord } from "@/features/chat/hooks/useCardChord";
import { toolDisplay } from "@/domain/tool-display";
import { TOOL_DISPLAY_CARD } from "@/lib/protocolValues/tools";
import { ApprovalMailEditor } from "./ApprovalMailEditor";
import "@/components/ui/approval-document.css";
import { Pager } from "@/components/ui/Pager";
import { DOCUMENT_FIELD_LABEL } from "@/domain/approval/documentFieldLabel";

const APPROVAL_DOCUMENT_KIND = { calendar: "calendar", mail: "mail" } as const;
type ApprovalDocumentKind = (typeof APPROVAL_DOCUMENT_KIND)[keyof typeof APPROVAL_DOCUMENT_KIND];

function approvalDocumentKind(toolName: string): ApprovalDocumentKind | undefined {
  const display = toolDisplay(toolName);
  if (display.mail !== undefined) return APPROVAL_DOCUMENT_KIND.mail;
  if (display.card === TOOL_DISPLAY_CARD.calendar) return APPROVAL_DOCUMENT_KIND.calendar;
  return undefined;
}

export function ApprovalBanner({
  docked
}: {
  docked?: {
    readonly approval: ChatApproval;
    readonly shortcut: boolean;
  };
} = {}): React.JSX.Element | null {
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
      if (selected.actions.kind === APPROVAL_ACTION_KIND.outcome) return "blocked";
      if (readSiteSecretApproval(selected.toolName, selected.presentation) !== null)
        return "blocked";
      if (
        readVaultKeyApproval(selected.toolName, selected.presentation)?.kind ===
        VAULT_KEY_APPROVAL_KIND.ask
      )
        return "blocked";
      if (readVaultCardApproval(selected.toolName, selected.presentation) !== null)
        return "blocked";
      if (docked?.shortcut === false) return "blocked";
      return mailApprovalSendable(
        selected.toolName,
        selected.presentation ?? undefined,
        frontEdits(selected)
      )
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
  const { toolId, toolName, presentation, path, diff } = approval;
  const fileChange = useMemo(
    () => readFileChangeApproval(toolName, approval.preview ?? undefined, diff ?? undefined),
    [toolName, approval.preview, diff]
  );
  const previewLine = presentation || fileChange ? "" : approval.preview;
  const pagePatch = !fileChange ? diff : undefined;
  const mail = readMailApproval(toolName, presentation ?? undefined);
  const isMail = mail !== null;
  const documentKind = presentation && approvalDocumentKind(toolName);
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
  const verifiesOutcome = approval.actions.kind === APPROVAL_ACTION_KIND.outcome;
  const approveChord =
    keyed &&
    live &&
    !verifiesOutcome &&
    readSiteSecretApproval(approval.toolName, approval.presentation) === null &&
    readVaultKeyApproval(approval.toolName, approval.presentation)?.kind !==
      VAULT_KEY_APPROVAL_KIND.ask &&
    readVaultCardApproval(approval.toolName, approval.presentation) === null &&
    (mailWords === null || mailWordsSendable(mailWords, mailEdit))
      ? shortcutKeyList("approveRequest")
      : undefined;
  const presentationTitle = presentation?.title ?? path;
  const account = presentation?.fields.find(
    (field) =>
      field.label === DOCUMENT_FIELD_LABEL.from || field.label === DOCUMENT_FIELD_LABEL.account
  )?.value;
  const contentPresentation =
    documentKind && account && presentation
      ? {
          ...presentation,
          fields: presentation.fields.filter(
            (field) => field.label !== DOCUMENT_FIELD_LABEL.account
          )
        }
      : presentation;
  const mailEditing =
    mailEdit === null || mailWords === null
      ? undefined
      : {
          fields: mailEdit.fields,
          words: mailWords,
          onChange: setMailWords,
          tabIndex: live ? 0 : -1
        };

  const command = readCommandApproval(toolName, presentation ?? undefined);
  const automation = approval.actions.editable
    ? readAutomationApproval(toolName, presentation ?? undefined)
    : null;
  const siteSecret = readSiteSecretApproval(toolName, presentation);
  const vaultKey = readVaultKeyApproval(toolName, presentation);
  const vaultCard = readVaultCardApproval(toolName, presentation);

  if (vaultCard !== null) {
    return (
      <div
        aria-hidden={!live || undefined}
        inert={!live || undefined}
        data-approval-tool-id={toolId}
        className="board-approval-card approval-card surface-panel surface-radius-md overflow-hidden"
      >
        {vaultCard.kind === VAULT_CARD_APPROVAL_KIND.pay ? (
          <PayCard approval={approval} card={vaultCard} live={live} onDismissWith={onDismissWith} />
        ) : (
          <FrameCard
            approval={approval}
            card={vaultCard}
            live={live}
            onDismissWith={onDismissWith}
          />
        )}
      </div>
    );
  }

  if (vaultKey !== null) {
    const Card = vaultKey.kind === VAULT_KEY_APPROVAL_KIND.use ? KeyUseCard : KeyAskCard;
    return (
      <div
        aria-hidden={!live || undefined}
        inert={!live || undefined}
        data-approval-tool-id={toolId}
        className="board-approval-card approval-card surface-panel surface-radius-md overflow-hidden"
      >
        <Card approval={approval} vaultKey={vaultKey} live={live} onDismissWith={onDismissWith} />
      </div>
    );
  }

  if (siteSecret !== null) {
    return (
      <div
        aria-hidden={!live || undefined}
        inert={!live || undefined}
        data-approval-tool-id={toolId}
        className="board-approval-card surface-panel surface-radius-md overflow-hidden"
      >
        <SiteSecretCard
          approval={approval}
          secret={siteSecret}
          live={live}
          onDismissWith={onDismissWith}
        />
      </div>
    );
  }

  if (automation !== null) {
    return (
      <div
        aria-hidden={!live || undefined}
        inert={!live || undefined}
        data-approval-tool-id={toolId}
        className="board-approval-card surface-panel surface-radius-md"
      >
        <AutomationApprovalCard
          approval={approval}
          automation={automation}
          live={live}
          onDismissWith={onDismissWith}
        />
      </div>
    );
  }

  const action = !command &&
    ((presentation && presentationSays(presentation)) ||
      (!presentation && fileChange) ||
      previewLine ||
      pagePatch) && (
      <ApprovalSections kind="details">
        {contentPresentation && (
          <ApprovalPresentationDetails
            toolName={toolName}
            presentation={contentPresentation}
            mailShowFrom={account ? false : showFrom}
            mailEditing={mailEditing}
          />
        )}
        {!presentation && fileChange && <ApprovalFileChangeDetails change={fileChange} />}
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
          onClick={() => setMailWords(mailEdit.words)}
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
      className={`board-approval-card approval-card surface-panel surface-radius-md overflow-hidden${documentKind ? " approval-document" : ""}`}
    >
      <div className="approval-card__heading">
        {documentKind ? (
          <CardHead
            source={
              documentKind === APPROVAL_DOCUMENT_KIND.mail ? "Email draft" : presentationTitle
            }
            trail={account}
          />
        ) : (
          <CardHead
            title={<h3 className="chat-card-title text-ink">{approvalHeadline(approval)}</h3>}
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
            command && presentation ? (
              <ApprovalPresentationDetails toolName={toolName} presentation={presentation} />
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
      {editorOpen && mail && mailEditing && (
        <ApprovalMailEditor
          mail={mail}
          editing={mailEditing}
          onClose={() => setEditorOpen(false)}
        />
      )}
    </div>
  );
}
