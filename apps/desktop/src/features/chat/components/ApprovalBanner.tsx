import { ApprovalSections } from "@/components/layout/ApprovalCardParts";
import { canDenyApprovalByReply } from "@arden-hq/protocol/chat";
import { GooglePermissionIssues } from "@/components/domain/GooglePermissionIssues";
import { useMemo, useState } from "react";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useSubscription } from "@/lib/react/useSubscription";
import { useDepsChanged } from "@/hooks/useDepsChanged";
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
import { standingGrantOf } from "@/domain/approval/approvalDecision";
import { ApprovalDecisionRow } from "@/components/domain/ApprovalDecisionRow";
import { ApprovalPresentationDetails } from "@/components/ui/ApprovalPresentationDetails";
import { readCommandApproval } from "@/domain/approval/approvalCommand";
import { approvalControls } from "@/domain/approval/approvalControls";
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
import { listGoogleAccounts } from "@/api/google";
import { mailDraftAccount } from "@/domain/approval/mailDraft";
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
import { readVaultKeyApproval } from "@/domain/approval/vaultKeyApproval";
import { KeyAskCard, KeyUseCard } from "@/features/chat/components/VaultKeyCards";
import { readVaultCardApproval } from "@/domain/approval/vaultCardApproval";
import { FrameCard, PayCard } from "@/features/chat/components/VaultCardCards";
import { useToolTitle } from "@/hooks/useToolTitle";
import { useCardChord } from "@/features/chat/hooks/useCardChord";
import { approvalDocumentKind } from "@/domain/approval/approvalDecision";
import { ApprovalMailEditor } from "./ApprovalMailEditor";
import "@/components/ui/approval-document.css";
import { Pager } from "@/components/ui/Pager";
import { useEventListener } from "@/lib/react/useEventListener";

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
    !canDenyApprovalByReply({ action: selected.action ?? undefined })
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
    approvalControls(approval).extras ? getApprovalEditsDraft(approval.toolId) : undefined;
  useCardChord(
    "approval",
    selected === undefined
      ? undefined
      : JSON.stringify([selected.runId, selected.toolId, docked?.shortcut !== false]),
    () => {
      if (selected === undefined) return "absent";
      if (selected.action === "verify_outcome") return "blocked";
      if (readSiteSecretApproval(selected.toolName, selected.presentation) !== null)
        return "blocked";
      if (readVaultKeyApproval(selected.toolName, selected.presentation)?.kind === "ask")
        return "blocked";
      // A payment is answered on its own button: Touch ID, or allowing a frame.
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
        selected.action === "verify_outcome"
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

function useGoogleAccountCount(wanted: boolean): number | null {
  const [count, setCount] = useState<number | null>(null);
  const [round, setRound] = useState(0);
  const wantedChanged = useDepsChanged([wanted]);
  if (wantedChanged) setCount(null);
  useAsyncWork(
    (signal) => {
      if (!wanted) return;
      return listGoogleAccounts().then(
        (response) => {
          if (!signal.aborted) setCount(response.accounts.length);
        },
        () => {
          if (!signal.aborted) setCount(null);
        }
      );
    },
    [wanted, round]
  );
  useEventListener(
    window,
    "focus",
    () => {
      setCount(null);
      setRound((value) => value + 1);
    },
    { enabled: wanted }
  );
  return count;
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
  const toolLabel = useToolTitle(toolName);
  const fileChange = useMemo(
    () => readFileChangeApproval(toolName, approval.preview ?? undefined, diff ?? undefined),
    [toolName, approval.preview, diff]
  );
  const previewLine = presentation || fileChange ? "" : approval.preview;
  const pagePatch = !fileChange ? diff : undefined;
  const extras = approvalControls(approval).extras;
  const mail = extras ? readMailApproval(toolName, presentation ?? undefined) : null;
  const isMail = mail !== null;
  const documentKind = presentation && approvalDocumentKind(toolName);
  const [editorOpen, setEditorOpen] = useState(false);
  const accountCount = useGoogleAccountCount(isMail);
  const mailEdit = mail?.edit ?? null;
  const [mailWords, setMailWordsState] = useState<MailWords | null>(() =>
    mailEdit === null ? null : mailWordsWith(mailEdit, getApprovalEditsDraft(toolId))
  );
  const setMailWords = (words: MailWords) => {
    setMailWordsState(words);
    if (mailEdit !== null) setApprovalEditsDraft(toolId, mailEditPatch(mailEdit, words));
  };
  const mailPatch =
    mailEdit === null || mailWords === null ? undefined : mailEditPatch(mailEdit, mailWords);
  const mailDraft = mailEdit === null ? null : mailDraftAccount(toolName, mailEdit);
  const showFrom = accountCount !== 1;
  const verifiesOutcome = approval.action === "verify_outcome";
  const approveChord =
    keyed &&
    live &&
    !verifiesOutcome &&
    readSiteSecretApproval(approval.toolName, approval.presentation) === null &&
    readVaultKeyApproval(approval.toolName, approval.presentation)?.kind !== "ask" &&
    readVaultCardApproval(approval.toolName, approval.presentation) === null &&
    (mailWords === null || mailWordsSendable(mailWords, mailEdit))
      ? shortcutKeyList("approveRequest")
      : undefined;
  const presentationTitle = presentation?.title ?? path;
  const account = presentation?.fields.find(
    (field) => field.label === "From" || field.label === "Account"
  )?.value;
  const contentPresentation =
    documentKind && account && presentation
      ? {
          ...presentation,
          fields: presentation.fields.filter((field) => field.label !== "Account")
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
  const automation = extras ? readAutomationApproval(toolName, presentation ?? undefined) : null;
  const siteSecret = extras ? readSiteSecretApproval(toolName, presentation) : null;
  const vaultKey = extras ? readVaultKeyApproval(toolName, presentation) : null;
  const vaultCard = extras ? readVaultCardApproval(toolName, presentation) : null;

  if (vaultCard !== null) {
    return (
      <div
        aria-hidden={!live || undefined}
        inert={!live || undefined}
        data-approval-tool-id={toolId}
        className="board-approval-card approval-card surface-panel surface-radius-md overflow-hidden"
      >
        {vaultCard.kind === "pay" ? (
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
    const Card = vaultKey.kind === "use" ? KeyUseCard : KeyAskCard;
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
          <p className="approval-card__preview m-0 font-mono text-sm text-ink-soft whitespace-pre-wrap [overflow-wrap:anywhere]">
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
        if (decision !== "reject" && mailWords !== null && !mailWordsSendable(mailWords, mailEdit))
          return;
        onDismissWith(decision === "reject" ? "reject" : "approve", () => {
          if (decision === "reject")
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
      {mailDraft !== null && mailWords !== null && (
        <MailDraftButton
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
            source={documentKind === "mail" ? "Email draft" : presentationTitle}
            trail={account}
          />
        ) : (
          <CardHead
            title={
              <h3 className="m-0 chat-card-title text-ink">
                {approvalHeadline({
                  verifiesOutcome,
                  fileChange,
                  title: presentationTitle,
                  toolLabel
                })}
              </h3>
            }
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
            onDismissWith(decision === "reject" ? "reject" : "approve", () =>
              decision === "allow_for_space"
                ? respondToApprovalForSpace(toolId, approval.runId ?? undefined)
                : respondToApproval(
                    toolId,
                    decision !== "reject",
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
