import {
  navigateToAppDestinationRef,
  navigateToAutomations,
  navigateToSession
} from "@/actions/navigation";
import { ReadingPeek } from "@/components/workspace/ReadingPeek";
import { Markdown } from "@/components/ui/Markdown";
import { Button } from "@/components/ui/Button";
import { type ReactNode } from "react";
import { type SenderRowModel, SENDER_KIND } from "@/domain/chat/senders";
import { splitLeadingJson } from "@arden-hq/protocol/chat";
import { CodeWell } from "@/components/ui/CodeWell";

export function SenderPeek({
  sender,
  open,
  onClose
}: {
  sender: SenderRowModel;
  open: boolean;
  onClose: () => void;
}): React.JSX.Element {
  const namedTitle = sender.name ? `${sender.label}, ${sender.name}` : sender.label;
  const title =
    sender.kind === SENDER_KIND.agent && sender.isReport
      ? `Report from ${sender.name}`
      : namedTitle;
  const footer = senderDoor(sender, onClose);
  return (
    <ReadingPeek
      open={open}
      onClose={onClose}
      layer="agent-report-peek"
      title={title}
      closeLabel="Close report"
      footer={footer}
    >
      <SenderBody body={sender.body} />
    </ReadingPeek>
  );
}

function SenderBody({ body }: { body: string }) {
  const leading = splitLeadingJson(body);
  if (leading === null) return <Markdown content={body} className="typeset-verbatim" />;
  return (
    <>
      <CodeWell>{leading.json}</CodeWell>
      {leading.rest.trim() && <Markdown content={leading.rest} className="typeset-verbatim" />}
    </>
  );
}

function senderDoor(sender: SenderRowModel, onClose: () => void): ReactNode {
  if (sender.kind === SENDER_KIND.agent && sender.sessionId !== null) {
    const sessionId = sender.sessionId;
    return (
      <Button
        variant="ghost"
        size="sm"
        onClick={() => {
          onClose();
          void navigateToSession(sessionId);
        }}
      >
        Open agent chat
      </Button>
    );
  }
  if (sender.kind === SENDER_KIND.agent && sender.sessionRef !== null) {
    const sessionRef = sender.sessionRef;
    return (
      <Button
        variant="ghost"
        size="sm"
        onClick={() => {
          onClose();
          void navigateToAppDestinationRef({ kind: "session", session_ref: sessionRef });
        }}
      >
        Open agent chat
      </Button>
    );
  }
  if (sender.kind === SENDER_KIND.automation && sender.taskId !== null) {
    const taskId = sender.taskId;
    return (
      <Button
        variant="ghost"
        size="sm"
        onClick={() => {
          onClose();
          void navigateToAutomations(taskId);
        }}
      >
        Open automation
      </Button>
    );
  }
  return undefined;
}
