import { sameJson } from "@arden-hq/std/json";
import { ApprovalSections } from "@/components/layout/ApprovalCardParts";
import { showNotice } from "@/lib/toast/toast";
import { useStore as useAppStore } from "@/stores";
import {
  isMailContent,
  ccRecipients,
  mailAddressProblem,
  type MailCard,
  type MailContent
} from "@arden-hq/protocol/sessions/mail";
import { APPROVAL_CARD_DETAIL } from "@arden-hq/protocol/chat";
import { useState } from "react";
import { useStore } from "zustand";
import { allowGoogleGrant } from "@/actions/googleGrant";
import { isApiStatus } from "@/api/core";
import { changeMail } from "@/api/mail";
import {
  ApprovalMailDetails,
  ApprovalMailEditor,
  type MailDetail
} from "@/components/ui/ApprovalMail";
import { Button } from "@/components/ui/Button";
import { CardHead, CardContent, CardFoot } from "@/components/ui/CardParts";
import { CopyButton } from "@/components/ui/CopyButton";
import { ExternalLink } from "@/components/ui/ExternalLink";
import { Fact, FactList } from "@/components/ui/FactList";
import { InlineEditField } from "@/components/ui/InlineEditField";
import { InlineError } from "@/components/ui/InlineError";
import { Select } from "@/components/ui/Select";
import { mailBuffer, senderFor } from "@/domain/approval/mailBuffer";
import { useOnMount } from "@/lib/react/useOnMount";
import { useSubscription } from "@/lib/react/useSubscription";
import { receiveMail, refreshMail } from "@/stores/mail";

const labels = {
  message: { title: "Email draft", action: "Send" },
  reply: { title: "Reply", action: "Reply" },
  reply_all: { title: "Reply to all", action: "Reply to all" }
} as const;

export function MailDraft({
  sessionId,
  card,
  live
}: {
  sessionId: string;
  card: MailCard;
  live: boolean;
}): React.JSX.Element {
  const [compact, collapse] = useState(false);
  return (
    <section className="board-approval-stack" aria-label="Draft email">
      {compact ? (
        <div className="approval-card__heading">
          <CardHead
            source={card.content.subject || labels[card.kind].title}
            trail={
              <Button size="sm" variant="ghost" disabled={!live} onClick={() => collapse(false)}>
                Open draft
              </Button>
            }
          />
        </div>
      ) : (
        <Draft sessionId={sessionId} server={card} live={live} onMinimize={() => collapse(true)} />
      )}
    </section>
  );
}

function Addresses({
  value,
  change
}: {
  value: MailContent;
  change: (value: MailContent) => void;
}) {
  return (
    <FactList>
      <Fact label="To" editing>
        <span className="inline-edit-host block h-[1lh] w-full">
          <InlineEditField
            label="To"
            value={value.to}
            placeholder="Recipient email"
            onChange={(to) => change({ ...value, to })}
          />
        </span>
      </Fact>
      <Fact label="Cc" editing>
        <span className="inline-edit-host block h-[1lh] w-full">
          <InlineEditField
            label="Cc"
            value={value.cc}
            placeholder="Add recipients"
            onChange={(cc) => change({ ...value, cc })}
          />
        </span>
      </Fact>
    </FactList>
  );
}

function Draft({
  server,
  live,
  sessionId,
  onMinimize
}: {
  server: MailCard;
  live: boolean;
  sessionId: string;
  onMinimize: () => void;
}) {
  const openPanel = useAppStore((state) => state.openPanel);
  const [buffer] = useState(() =>
    mailBuffer(sessionId, server, {
      change: (input) => changeMail(sessionId, input),
      consent: (account) => allowGoogleGrant({ grant: "gmail_drafts", account }),
      updated: (next) => {
        receiveMail(sessionId, next);
        if (next.state === "sent")
          showNotice(
            { title: `Email sent to ${next.content.to.trim()}` },
            `mail:${sessionId}:${next.ref}`
          );
      },
      refresh: () => refreshMail(sessionId),
      conflict: (cause) => isApiStatus(cause, 409)
    })
  );
  useSubscription(() => buffer.receive(server), [buffer, server]);
  useOnMount(buffer.connect);
  const { card, value, phase } = useStore(buffer.store);
  const [open, setOpen] = useState(false);
  const [discard, confirmDiscard] = useState(false);
  const from = senderFor({ card, value });
  const reply = card.kind !== "message";
  const busy = phase.kind === "busy" || card.state === "saving" || card.state === "sending";
  const locked = !live || busy || card.state !== "draft" || phase.kind === "conflict";
  const addressProblem = mailAddressProblem(value, card.kind);
  const missing =
    !isMailContent(value) ||
    addressProblem !== undefined ||
    !value.to.trim() ||
    !value.body.trim() ||
    !card.accounts.includes(from);
  const message: MailDetail = {
    kind: APPROVAL_CARD_DETAIL.mail,
    from,
    to: ccRecipients(value.to).filter(Boolean),
    cc: ccRecipients(value.cc).filter(Boolean),
    subject: value.subject,
    body: value.body,
    edit: null
  };
  const editing = {
    fields: reply ? (["body"] as const) : (["subject", "body"] as const),
    words: { subject: value.subject, body: value.body, omit_attachments: [] },
    onChange: ({ subject, body }: { subject: string; body: string }) =>
      buffer.edit({ ...value, subject, body }),
    tabIndex: 0
  };
  const recipients = locked || reply ? undefined : <Addresses value={value} change={buffer.edit} />;
  const problem = card.problem.kind === "problem" ? card.problem.text : addressProblem;
  const error = phase.kind === "error" || phase.kind === "conflict" ? phase.message : problem;
  const saving = phase.kind === "busy" && phase.action === "save";
  const sending = phase.kind === "busy" && phase.action === "send";
  const copy = [value.subject, value.body].filter(Boolean).join("\n\n");
  const source =
    card.gmail.kind === "saved" ? (
      <ExternalLink href={card.gmail.href} quiet>
        {card.gmail.current && sameJson(value, card.content) ? "Saved in Gmail" : "Gmail draft"}
      </ExternalLink>
    ) : (
      labels[card.kind].title
    );
  const sender =
    (card.accounts.length > 1 || (card.accounts.length === 1 && !card.accounts.includes(from))) &&
    !reply &&
    card.gmail.kind === "local" ? (
      <Select
        aria-label="From"
        appearance="sentence-word"
        size="sm"
        value={card.accounts.includes(from) ? from : ""}
        disabled={locked}
        placeholder="Choose account"
        options={card.accounts.map((email) => ({ value: email, label: email }))}
        onChange={(account) => buffer.edit({ ...value, account })}
      />
    ) : (
      from
    );
  return (
    <div
      className="board-approval-card surface-panel surface-radius-md approval-card approval-document overflow-hidden"
      aria-busy={busy}
      data-mail-draft={server.ref}
    >
      <div className="approval-card__heading">
        <CardHead
          source={source}
          trail={
            <>
              {sender}
              <CopyButton text={copy} label="Copy email" size="xs" />
              <Button size="xs" variant="ghost" onClick={onMinimize}>
                Minimize
              </Button>
            </>
          }
        />
      </div>
      <div className="approval-decision" role="group" aria-label="Email actions">
        <CardContent
          kind="approval"
          actions={
            <CardFoot
              end={
                <>
                  {card.state === "uncertain" && (
                    <Button
                      variant="secondary"
                      disabled={!live || busy}
                      onClick={() => void buffer.commit("discard")}
                    >
                      Dismiss
                    </Button>
                  )}
                  {phase.kind === "conflict" && (
                    <Button variant="secondary" onClick={() => buffer.reload(server)}>
                      Open latest
                    </Button>
                  )}
                  {!locked && discard && (
                    <>
                      <Button variant="ghost" onClick={() => confirmDiscard(false)}>
                        Cancel
                      </Button>
                      <Button
                        variant="secondary"
                        tone="danger"
                        onClick={() => void buffer.commit("discard")}
                      >
                        Discard local draft
                      </Button>
                    </>
                  )}
                  {!discard && card.state !== "uncertain" && phase.kind !== "conflict" && (
                    <>
                      <Button
                        variant="ghost"
                        disabled={locked}
                        onClick={() => confirmDiscard(true)}
                      >
                        Discard
                      </Button>
                      <Button variant="ghost" disabled={locked} onClick={() => setOpen(true)}>
                        Edit
                      </Button>
                      {card.actions.includes("save") && (
                        <Button
                          variant="secondary"
                          disabled={locked || missing}
                          onClick={() => void buffer.commit("save")}
                        >
                          {saving ? "Saving…" : "Save to Gmail"}
                        </Button>
                      )}
                      {card.actions.includes("send") && (
                        <Button
                          variant="primary"
                          disabled={locked || missing}
                          onClick={() => void buffer.commit("send")}
                        >
                          {sending ? "Sending…" : labels[card.kind].action}
                        </Button>
                      )}
                    </>
                  )}
                </>
              }
            />
          }
        >
          <ApprovalSections kind="details">
            <ApprovalMailDetails
              mail={message}
              attachments={[]}
              editing={locked ? undefined : editing}
              recipients={recipients}
            />
          </ApprovalSections>
          {error && <InlineError>{error}</InlineError>}
          {!error && !busy && card.actions.length === 0 && (
            <InlineError
              tone="muted"
              action={
                card.accounts.length === 0 ? (
                  <Button
                    size="sm"
                    variant="quiet"
                    onClick={() =>
                      openPanel({ panel: "settings", tab: "integrations", target: "gmail" })
                    }
                  >
                    Gmail settings
                  </Button>
                ) : undefined
              }
            >
              Saved in Arden. Gmail actions aren’t available for this draft.
            </InlineError>
          )}
        </CardContent>
      </div>
      {open && !locked && (
        <ApprovalMailEditor
          mail={message}
          attachments={[]}
          editing={editing}
          recipients={recipients}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}
