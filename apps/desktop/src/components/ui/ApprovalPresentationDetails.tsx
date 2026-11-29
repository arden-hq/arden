import { ApprovalSections } from "@/components/layout/ApprovalCardParts";
import { ApprovalAttachments } from "@/components/ui/ApprovalAttachments";
import { type ComponentProps } from "react";
import {
  APPROVAL_CARD_DETAIL,
  IMAGE_RING,
  PRESENTATION_BODY,
  PRESENTATION_IMAGE,
  PRESENTATION_TEXT,
  PREVIOUS_VALUE,
  type ApprovalCardDetail,
  type ApprovalPresentation
} from "@arden-hq/protocol/chat";
import { presentationSays } from "@/domain/approval/approvalFields";
import { Stack } from "@/components/layout/Layout";
import { CodeWell } from "@/components/ui/CodeWell";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { Fact, FactList } from "@/components/ui/FactList";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import { ProseTextDiff, WordDiffMarks } from "@/components/ui/ProseHunkDiff";
import { StreamingCode } from "@/components/ui/StreamingCode";
import { useCodeHighlighter } from "@/hooks/useCodeHighlighter";
import { ApprovalMailDetails } from "@/components/ui/ApprovalMail";

type CommandDetail = Extract<
  ApprovalCardDetail,
  { readonly kind: typeof APPROVAL_CARD_DETAIL.command }
>;

type CalendarDetail = Extract<
  ApprovalCardDetail,
  { readonly kind: typeof APPROVAL_CARD_DETAIL.calendar }
>;

interface ApprovalPresentationDetailsProps {
  detail: ApprovalCardDetail;
  presentation: ApprovalPresentation;
  mailShowFrom?: boolean;
  mailEditing?: ComponentProps<typeof ApprovalMailDetails>["editing"];
}

export function ApprovalPresentationDetails({
  detail,
  presentation,
  mailShowFrom,
  mailEditing
}: ApprovalPresentationDetailsProps): React.JSX.Element | null {
  switch (detail.kind) {
    case APPROVAL_CARD_DETAIL.command:
      return <CommandDetails command={detail} />;
    case APPROVAL_CARD_DETAIL.mail:
      return (
        <ApprovalMailDetails
          mail={detail}
          attachments={presentation.attachments}
          showFrom={mailShowFrom}
          editing={mailEditing}
        />
      );
    case APPROVAL_CARD_DETAIL.calendar:
      return <ApprovalCalendar calendar={detail} presentation={presentation} />;
    case APPROVAL_CARD_DETAIL.none:
    case APPROVAL_CARD_DETAIL.fileChange:
    case APPROVAL_CARD_DETAIL.siteSecret:
    case APPROVAL_CARD_DETAIL.vaultKey:
    case APPROVAL_CARD_DETAIL.vaultCardPay:
    case APPROVAL_CARD_DETAIL.vaultCardFrame:
    case APPROVAL_CARD_DETAIL.automation:
      break;
  }

  if (!presentationSays(presentation)) return null;

  return (
    <ApprovalSections kind="details">
      {presentation.subject.kind === PRESENTATION_TEXT.text ? (
        <p className="text-fixed-label leading-[calc(1.25/0.875)] font-medium text-ink [overflow-wrap:anywhere]">
          {presentation.subject.text}
        </p>
      ) : null}
      {presentation.image.kind === PRESENTATION_IMAGE.image ? (
        <ApprovalImage image={presentation.image} />
      ) : null}
      <ApprovalFields fields={presentation.fields} body={presentation.body} />
      <ApprovalAttachments attachments={presentation.attachments} />
    </ApprovalSections>
  );
}

function ApprovalCalendar({
  calendar,
  presentation
}: {
  calendar: CalendarDetail;
  presentation: ApprovalPresentation;
}) {
  return (
    <section className="min-w-0" data-approval-calendar>
      <div className="pt-5 px-[var(--approval-document-inset,var(--space-5))] pb-3">
        <h2 className="text-xl leading-snug font-semibold text-ink [overflow-wrap:anywhere]">
          {calendar.heading}
        </h2>
      </div>
      <EdgeScroll
        className="max-h-85 overflow-y-auto overscroll-contain [--scroll-edge-start:var(--space-3)] [--scroll-edge-end:var(--space-4)]"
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

function ApprovalFields({
  fields,
  body,
  scrollBody = true
}: {
  fields: ApprovalPresentation["fields"];
  body: ApprovalPresentation["body"];
  scrollBody?: boolean;
}) {
  const bodyContent =
    body.kind === PRESENTATION_BODY.body &&
    (body.before.kind === PREVIOUS_VALUE.none || body.before.text === body.text ? (
      <InlineMarkup text={body.text} />
    ) : (
      <ProseTextDiff before={body.before.text} after={body.text} />
    ));
  return (
    <>
      {fields.length > 0 && (
        <FactList>
          {fields.map((field, index) => (
            <Fact key={`${field.label}:${index}`} label={field.label}>
              {field.from.kind === PREVIOUS_VALUE.none || field.from.text === field.value ? (
                field.value
              ) : (
                <>
                  <WordDiffMarks line={field.from.text} change="removed" />
                  <span aria-hidden className="px-1.5 text-muted">
                    →
                  </span>
                  <WordDiffMarks line={field.value} change="added" />
                </>
              )}
            </Fact>
          ))}
        </FactList>
      )}
      {body.kind === PRESENTATION_BODY.body && (
        <Stack gap="xs">
          <div className="text-fixed-metadata leading-[calc(1/0.75)] font-medium text-muted">
            {body.label}
          </div>
          {scrollBody ? (
            <EdgeScroll
              className="max-h-[var(--approval-nested-payload-cap,8.4em)] overflow-y-auto overscroll-contain [--scroll-edge-start:var(--space-3)] [--scroll-edge-end:var(--space-4)] whitespace-pre-wrap [overflow-wrap:anywhere] text-label leading-relaxed text-ink"
              tabIndex={0}
            >
              {bodyContent}
            </EdgeScroll>
          ) : (
            <div className="whitespace-pre-wrap [overflow-wrap:anywhere] text-fixed-label leading-relaxed text-ink">
              {bodyContent}
            </div>
          )}
        </Stack>
      )}
    </>
  );
}

function ApprovalImage({
  image
}: {
  image: Extract<ApprovalPresentation["image"], { kind: typeof PRESENTATION_IMAGE.image }>;
}) {
  const ring = image.ring;
  return (
    <div className="relative justify-self-start max-w-full overflow-hidden rounded-inner border border-line leading-none">
      <img
        className="block h-auto w-[var(--approval-image-width)] max-w-full"
        src={image.src}
        width={image.width}
        height={image.height}
        alt="Where it is on the page"
      />
      {ring.kind === IMAGE_RING.marked ? (
        <span
          aria-hidden
          className="pointer-events-none absolute rounded-mark shadow-[0_0_0_2px_var(--accent)]"
          style={{
            left: `${ring.x * 100}%`,
            top: `${ring.y * 100}%`,
            width: `${ring.width * 100}%`,
            height: `${ring.height * 100}%`
          }}
        />
      ) : null}
    </div>
  );
}

function CommandDetails({ command }: { command: CommandDetail }) {
  const highlight = useCodeHighlighter();
  return (
    <>
      <CodeWell
        tone="ink"
        className="leading-[var(--leading-body)]"
        size="compact"
        tabIndex={0}
        role="region"
        aria-label={command.running === null ? "Command" : "Input"}
      >
        <StreamingCode
          className="language-bash"
          code={command.command}
          highlight={highlight}
          language="bash"
        />
      </CodeWell>
      {command.warnings.length > 0 && (
        <FactList>
          {command.warnings.map((warning, index) => (
            <Fact key={index} label="Warning">
              {warning}
            </Fact>
          ))}
        </FactList>
      )}
    </>
  );
}
