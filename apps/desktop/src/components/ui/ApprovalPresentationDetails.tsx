import { ApprovalSections } from "@/components/layout/ApprovalCardParts";
import { ApprovalAttachments } from "@/components/ui/ApprovalAttachments";
import { type ComponentProps } from "react";
import {
  IMAGE_RING,
  PRESENTATION_IMAGE,
  PRESENTATION_TEXT,
  type ApprovalPresentation
} from "@arden-hq/protocol/chat";
import { CodeWell } from "@/components/ui/CodeWell";
import { Fact, FactList } from "@/components/ui/FactList";
import { StreamingCode } from "@/components/ui/StreamingCode";
import { useCodeHighlighter } from "@/hooks/useCodeHighlighter";
import { readCommandApproval, type CommandApproval } from "@/domain/approval/approvalCommand";
import { presentationSays } from "@/domain/approval/approvalVerbs";
import { readMailApproval } from "@/domain/approval/approvalMail";
import { ApprovalMailDetails } from "@/components/ui/ApprovalMail";
import { ApprovalFields } from "@/components/ui/ApprovalFields";
import { ApprovalCalendar } from "@/components/ui/ApprovalCalendar";
import { toolDisplay } from "@/domain/tool-display";
import { TOOL_DISPLAY_CARD } from "@/lib/protocolValues/tools";

interface ApprovalPresentationDetailsProps {
  toolName: string;
  presentation: ApprovalPresentation;
  mailShowFrom?: boolean;
  mailEditing?: ComponentProps<typeof ApprovalMailDetails>["editing"];
}

export function ApprovalPresentationDetails({
  toolName,
  presentation,
  mailShowFrom,
  mailEditing
}: ApprovalPresentationDetailsProps): React.JSX.Element | null {
  const command = readCommandApproval(toolName, presentation);
  if (command) return <CommandDetails command={command} />;
  const mail = readMailApproval(toolName, presentation);
  if (mail)
    return <ApprovalMailDetails mail={mail} showFrom={mailShowFrom} editing={mailEditing} />;

  if (toolDisplay(toolName).card === TOOL_DISPLAY_CARD.calendar)
    return <ApprovalCalendar presentation={presentation} />;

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

function CommandDetails({ command }: { command: CommandApproval }) {
  const highlight = useCodeHighlighter();
  return (
    <>
      <CodeWell
        className="arden-code-well--statement"
        size="compact"
        tabIndex={0}
        role="region"
        aria-label={command.running === undefined ? "Command" : "Input"}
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
