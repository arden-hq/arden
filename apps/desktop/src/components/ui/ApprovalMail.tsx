import { type ReactNode } from "react";
import { Textarea } from "@/components/ui/Textarea";
import { ApprovalAttachments } from "@/components/ui/ApprovalAttachments";
import { Badge } from "@/components/ui/Badge";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { Fact, FactList } from "@/components/ui/FactList";
import { InlineEditField } from "@/components/ui/InlineEditField";
import {
  type MailApproval,
  type MailWords,
  MAIL_HEADER_KIND
} from "@/domain/approval/approvalMail";
import { DOCUMENT_FIELD_LABEL } from "@/domain/approval/documentFieldLabel";
import "@/components/ui/approval-document.css";
import "@/components/layout/approval-facts.css";

interface MailEditing {
  readonly fields: ReadonlyArray<keyof MailWords>;
  readonly words: MailWords;
  readonly onChange: (words: MailWords) => void;
  readonly tabIndex: number;
}

export function ApprovalMailDetails({
  mail,
  editing,
  showFrom = false
}: {
  mail: MailApproval;
  showFrom?: boolean | undefined;
  editing?: MailEditing | undefined;
}): React.JSX.Element {
  const edits = editing;
  const headers = showFrom
    ? mail.headers
    : mail.headers.filter((row) => row.label !== DOCUMENT_FIELD_LABEL.from);
  const subjectHeader = mail.headers.find((row) => row.label === DOCUMENT_FIELD_LABEL.subject);
  const subject = subjectHeader?.kind === MAIL_HEADER_KIND.text ? subjectHeader.value : "";
  const subjectField: ReactNode = edits?.fields.includes("subject") ? (
    <span className="inline-edit-host block h-[1lh] text-base font-semibold">
      <InlineEditField
        label="Subject"
        value={edits.words.subject}
        tabIndex={edits.tabIndex}
        onChange={(value) => edits.onChange({ ...edits.words, subject: value })}
      />
    </span>
  ) : (
    subject
  );

  return (
    <div className="approval-mail" data-approval-mail>
      <FactList>
        {headers
          .filter((row) => row.label !== DOCUMENT_FIELD_LABEL.subject)
          .map((row) => (
            <Fact
              key={row.label}
              label={row.label}
              kind={row.kind === MAIL_HEADER_KIND.text ? "text" : "chips"}
            >
              {row.kind === MAIL_HEADER_KIND.text
                ? row.value
                : row.addresses.map((address) => <Recipient key={address} address={address} />)}
            </Fact>
          ))}
      </FactList>
      <h3 className="approval-mail__subject">{subjectField}</h3>
      <div className="approval-mail__body scroll-frame" data-plate="well">
        <EdgeScroll
          className="scroll-frame__body approval-document__payload"
          tabIndex={edits?.tabIndex ?? 0}
          role="region"
          aria-label="Message body"
        >
          {edits?.fields.includes("body") ? (
            <Textarea
              appearance="inline"
              aria-label="Message"
              className="approval-mail__message"
              value={edits.words.body}
              tabIndex={edits.tabIndex}
              onChange={(event) => edits.onChange({ ...edits.words, body: event.target.value })}
            />
          ) : (
            <p className="whitespace-pre-wrap break-words text-ink">{mail.body}</p>
          )}
        </EdgeScroll>
      </div>
      {mail.attachments.length > 0 && (
        <div className="approval-mail__attachments">
          <ApprovalAttachments
            attachments={mail.attachments}
            omitted={edits?.words.omit_attachments}
            onOmit={
              edits?.fields.includes("omit_attachments")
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
        <span aria-hidden className="approval-mail__avatar">
          {address.charAt(0).toUpperCase()}
        </span>
      }
    >
      {address}
    </Badge>
  );
}
