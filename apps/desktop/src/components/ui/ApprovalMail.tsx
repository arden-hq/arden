import type { ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { CardFoot } from "@/components/ui/CardParts";
import { Dialog } from "@/components/ui/Dialog";
import type { MailWords } from "@/domain/approval/approvalMail";
import {
  APPROVAL_CARD_DETAIL,
  MAIL_EDIT_FIELD,
  type ApprovalCardDetail,
  type ApprovalPresentation
} from "@arden-hq/protocol/chat";
import { Textarea } from "@/components/ui/Textarea";
import { ApprovalAttachments } from "@/components/ui/ApprovalAttachments";
import { Badge } from "@/components/ui/Badge";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { Fact, FactList } from "@/components/ui/FactList";
import { InlineEditField } from "@/components/ui/InlineEditField";

export type MailDetail = Extract<
  ApprovalCardDetail,
  { readonly kind: typeof APPROVAL_CARD_DETAIL.mail }
>;

interface MailEditing {
  readonly fields: ReadonlyArray<keyof MailWords>;
  readonly words: MailWords;
  readonly onChange: (words: MailWords) => void;
  readonly tabIndex: number;
}

export function ApprovalMailDetails({
  mail,
  attachments,
  editing,
  recipients,
  showFrom = false
}: {
  mail: MailDetail;
  attachments: ApprovalPresentation["attachments"];
  recipients?: ReactNode;
  showFrom?: boolean | undefined;
  editing?: MailEditing | undefined;
}): React.JSX.Element {
  const edits = editing;
  const subjectField: ReactNode = edits?.fields.includes(MAIL_EDIT_FIELD.subject) ? (
    <span className="inline-edit-host block h-[1lh] text-fixed-body leading-normal font-semibold">
      <InlineEditField
        label="Subject"
        placeholder="Subject"
        value={edits.words.subject}
        tabIndex={edits.tabIndex}
        onChange={(value) => edits.onChange({ ...edits.words, subject: value })}
      />
    </span>
  ) : (
    mail.subject
  );

  return (
    <div
      className="approval-mail min-w-0 px-[var(--approval-document-inset,var(--space-5))] [&>.fact-list]:pt-1 [&>.fact-list]:pb-0.5"
      data-approval-mail
    >
      {recipients ?? (
        <FactList>
          {showFrom && mail.from && (
            <Fact label="From" kind="text">
              {mail.from}
            </Fact>
          )}
          <Fact label="To" kind="chips">
            {mail.to.map((address) => (
              <Recipient key={address} address={address} />
            ))}
          </Fact>
          {mail.cc.length > 0 && (
            <Fact label="Cc" kind="chips">
              {mail.cc.map((address) => (
                <Recipient key={address} address={address} />
              ))}
            </Fact>
          )}
        </FactList>
      )}
      <h3 className="min-w-0 my-0 pt-2.5 pb-1 text-body font-semibold leading-[var(--leading-body)] [overflow-wrap:anywhere]">
        {subjectField}
      </h3>
      <div
        className="scroll-frame mt-1 mb-3 text-[length:var(--text-base)] leading-[var(--leading-body)] max-h-42 [.approval-document--editor_&]:max-h-80 text-ink"
        data-plate="well"
      >
        <EdgeScroll
          className="scroll-frame__body overscroll-contain [--scroll-edge-start:var(--space-3)] [--scroll-edge-end:var(--space-4)]"
          tabIndex={edits?.tabIndex ?? 0}
          role="region"
          aria-label="Message body"
        >
          {edits?.fields.includes(MAIL_EDIT_FIELD.body) ? (
            <Textarea
              appearance="inline"
              aria-label="Message"
              placeholder="Write your email"
              className="block [field-sizing:content] [overflow-wrap:anywhere]"
              value={edits.words.body}
              tabIndex={edits.tabIndex}
              onChange={(event) => edits.onChange({ ...edits.words, body: event.target.value })}
            />
          ) : (
            <p className="whitespace-pre-wrap break-words text-ink">{mail.body}</p>
          )}
        </EdgeScroll>
      </div>
      {attachments.length > 0 && (
        <div className="approval-mail__attachments [--row-pad-inline:0px] py-3">
          <ApprovalAttachments
            attachments={attachments}
            omitted={edits?.words.omit_attachments}
            onOmit={
              edits?.fields.includes(MAIL_EDIT_FIELD.omitAttachments)
                ? (omit_attachments) => edits.onChange({ ...edits.words, omit_attachments })
                : undefined
            }
            tabIndex={edits?.tabIndex}
          />
        </div>
      )}
    </div>
  );
}

function Recipient({ address }: { address: string }) {
  return (
    <Badge
      size="md"
      shape="rounded"
      wrap
      icon={
        <span
          aria-hidden
          className="grid size-4 flex-none place-items-center rounded-full bg-accent-soft text-accent-strong text-metadata leading-none"
        >
          {address.charAt(0).toUpperCase()}
        </span>
      }
    >
      {address}
    </Badge>
  );
}

export function ApprovalMailEditor({
  mail,
  attachments,
  editing,
  recipients,
  onClose
}: {
  mail: MailDetail;
  attachments: ApprovalPresentation["attachments"];
  editing: MailEditing;
  recipients?: ReactNode;
  onClose: () => void;
}): React.JSX.Element {
  return (
    <Dialog
      open
      onClose={onClose}
      size="md"
      header={{ title: "Edit email" }}
      footer={
        <CardFoot
          end={
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          }
        />
      }
    >
      <div className="approval-document approval-document--editor">
        <ApprovalMailDetails
          mail={mail}
          attachments={attachments}
          showFrom
          editing={editing}
          recipients={recipients}
        />
      </div>
    </Dialog>
  );
}
