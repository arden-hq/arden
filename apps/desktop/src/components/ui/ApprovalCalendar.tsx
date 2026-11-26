import { ApprovalSections } from "@/components/layout/ApprovalCardParts";
import { ApprovalAttachments } from "@/components/ui/ApprovalAttachments";
import {
  PREVIOUS_VALUE,
  PRESENTATION_TEXT,
  type ApprovalPresentation
} from "@arden-hq/protocol/chat";
import { ApprovalFields } from "@/components/ui/ApprovalFields";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { DOCUMENT_FIELD_LABEL } from "@/domain/approval/documentFieldLabel";

export function ApprovalCalendar({
  presentation
}: {
  presentation: ApprovalPresentation;
}): React.JSX.Element {
  const heading =
    presentation.fields.find((field) => field.label === DOCUMENT_FIELD_LABEL.event) ??
    presentation.fields.find(
      (field) =>
        field.label === DOCUMENT_FIELD_LABEL.title && field.from.kind === PREVIOUS_VALUE.none
    );
  const fields = presentation.fields.filter((field) => field !== heading);
  return (
    <section className="approval-calendar" data-approval-calendar>
      <div className="approval-calendar__heading">
        <h2 className="text-xl leading-snug font-semibold text-ink [overflow-wrap:anywhere]">
          {heading?.value ??
            (presentation.subject.kind === PRESENTATION_TEXT.text
              ? presentation.subject.text
              : presentation.title)}
        </h2>
      </div>
      <EdgeScroll
        className="approval-calendar__body approval-document__payload"
        tabIndex={0}
        role="region"
        aria-label="Details"
      >
        <ApprovalSections kind="calendar">
          <ApprovalFields fields={fields} body={presentation.body} scrollBody={false} />
          {presentation.attachments.length > 0 && (
            <ApprovalAttachments attachments={presentation.attachments} />
          )}
        </ApprovalSections>
      </EdgeScroll>
    </section>
  );
}
