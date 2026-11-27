import { ApprovalSections } from "@/components/layout/ApprovalCardParts";
import { ApprovalAttachments } from "@/components/ui/ApprovalAttachments";
import { type ComponentProps } from "react";
import {
  APPROVAL_CARD_DETAIL,
  IMAGE_RING,
  PRESENTATION_IMAGE,
  PRESENTATION_TEXT,
  type ApprovalCardDetail,
  type ApprovalPresentation
} from "@arden-hq/protocol/chat";
import { presentationSays } from "@/domain/approval/approvalFields";
import { CodeWell } from "@/components/ui/CodeWell";
import { Fact, FactList } from "@/components/ui/FactList";
import { StreamingCode } from "@/components/ui/StreamingCode";
import { useCodeHighlighter } from "@/hooks/useCodeHighlighter";
import { ApprovalMailDetails } from "@/components/ui/ApprovalMail";
import { ApprovalFields } from "@/components/ui/ApprovalFields";
import { ApprovalCalendar } from "@/components/ui/ApprovalCalendar";

type CommandDetail = Extract<
  ApprovalCardDetail,
  { readonly kind: typeof APPROVAL_CARD_DETAIL.command }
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
        <p className="text-sm font-medium text-ink [overflow-wrap:anywhere]">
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
        className="text-ink leading-[var(--leading-body)]"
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
