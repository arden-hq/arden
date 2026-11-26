import { ApprovalSections } from "@/components/layout/ApprovalCardParts";
import { ApprovalAttachments } from "@/components/ui/ApprovalAttachments";
import {
  APPROVAL_CARD_DETAIL,
  type ApprovalCardDetail,
  type ApprovalPresentation
} from "@arden-hq/protocol/chat";
import { ApprovalFields } from "@/components/ui/ApprovalFields";
import { EdgeScroll } from "@/components/ui/EdgeScroll";

type CalendarDetail = Extract<
  ApprovalCardDetail,
  { readonly kind: typeof APPROVAL_CARD_DETAIL.calendar }
>;

export function ApprovalCalendar({
  calendar,
  presentation
}: {
  calendar: CalendarDetail;
  presentation: ApprovalPresentation;
}): React.JSX.Element {
  return (
    <section className="approval-calendar" data-approval-calendar>
      <div className="approval-calendar__heading">
        <h2 className="text-xl leading-snug font-semibold text-ink [overflow-wrap:anywhere]">
          {calendar.heading}
        </h2>
      </div>
      <EdgeScroll
        className="approval-calendar__body approval-document__payload"
        tabIndex={0}
        role="region"
        aria-label="Details"
      >
        <ApprovalSections kind="calendar">
          <ApprovalFields fields={calendar.fields} body={presentation.body} scrollBody={false} />
          {presentation.attachments.length > 0 && (
            <ApprovalAttachments attachments={presentation.attachments} />
          )}
        </ApprovalSections>
      </EdgeScroll>
    </section>
  );
}
