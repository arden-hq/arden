import { useSenderRow } from "@/features/chat/hooks/useSenderRow";
import { WorkflowDelivery } from "@/features/chat/components/WorkflowWork";
import { useState } from "react";
import clsx from "clsx";
import { CalendarClock, Layers, Terminal } from "@/components/icons";
import { ReportSentence } from "@/features/chat/components/ReportPresentation";
import { reportSentenceText, senderReportSentence } from "@/domain/chat/reportPresentation";
import { SenderPeek } from "@/features/chat/components/SenderPeek";
import { entryAnimation, useMessage } from "@/features/chat/lib/messageShared";
import { senderTone } from "@/domain/chat/senders";
import { useStore } from "@/stores";
import { workflowTitle } from "@/stores/workflow-trace";
import { inlineLabel } from "@/lib/markdown/inlineMarkup";
import { activatesRow } from "@/lib/dom/rowButton";

const GLYPH = {
  automation: CalendarClock,
  workflow: Layers,
  command: Terminal
} as const;

export function SenderRow({ id }: { id: string }): React.JSX.Element | null {
  const message = useMessage(id);
  const [open, setOpen] = useState(false);
  const sender = useSenderRow(id);
  const ref = sender?.sessionRef ?? null;
  const sessionId = useStore((state) => state.currentSessionId);
  const workflowRef = sender?.workflowRef ?? null;
  const workflowName = useStore((s) =>
    workflowRef === null ? undefined : workflowTitle(s.messages, workflowRef)
  );
  if (!message || !sender) return null;

  if (sender.kind === "agent") return null;

  const Glyph = GLYPH[sender.kind];
  const name = workflowName ?? (sender.name.length > 0 && sender.name !== ref ? sender.name : null);
  const reveal = () => setOpen(true);
  const sentence = senderReportSentence(sender, name);
  let title = reportSentenceText(sentence);
  if (workflowRef === null)
    title = [sender.label, name, sender.contextLabel, sender.outcome, inlineLabel(sender.preview)]
      .filter((part): part is string => part !== null && part.length > 0)
      .join(", ");

  if (workflowRef)
    return sessionId === null ? null : (
      <WorkflowDelivery
        key={`${sessionId}:${workflowRef}`}
        workflowRef={workflowRef}
        sessionId={sessionId}
      />
    );

  return (
    <>
      <div
        role="button"
        tabIndex={0}
        data-id={id}
        data-outcome={sender.outcome ?? undefined}
        data-tone={senderTone(sender.outcome)}
        className={clsx("board-event board-sender-line", entryAnimation(message, "board-arrive"))}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={title}
        onClick={reveal}
        onKeyDown={(event) => {
          if (!activatesRow(event)) return;
          event.preventDefault();
          reveal();
        }}
      >
        <ReportSentence Glyph={Glyph} {...sentence} />
      </div>
      <SenderPeek sender={sender} open={open} onClose={() => setOpen(false)} />
    </>
  );
}
