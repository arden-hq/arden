import { useMemo, useState, type ReactNode } from "react";
import { splitLeadingJson } from "@arden-hq/protocol/chat";
import { nameText } from "@arden-hq/protocol/sessions";
import {
  navigateToAppDestinationRef,
  navigateToAutomations,
  navigateToSession
} from "@/actions/navigation";
import { CalendarClock, Layers, Terminal } from "@/components/icons";
import { EventLine } from "@/components/layout/EventLine";
import { Button } from "@/components/ui/Button";
import { CodeWell } from "@/components/ui/CodeWell";
import { Markdown } from "@/components/ui/Markdown";
import { ReadingPeek } from "@/components/workspace/ReadingPeek";
import { reportSentenceText, senderReportSentence } from "@/domain/chat/reportPresentation";
import { senderRowModel, senderTone, type SenderRowModel } from "@/domain/chat/senders";
import { WorkflowDelivery } from "@/features/chat/components/WorkflowWork";
import { entryAnimation, useMessage } from "@/features/chat/lib/messageShared";
import { inlineLabel } from "@/lib/markdown/inlineMarkup";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import { sessionByRef } from "@/stores/session-sets";
import { workflowTitle } from "@/stores/workflow-trace";

const GLYPH = {
  automation: CalendarClock,
  workflow: Layers,
  command: Terminal
} as const;

export function SenderRow({ id }: { id: string }): React.JSX.Element | null {
  const message = useMessage(id);
  const [open, setOpen] = useState(false);
  const modelled = useMemo(() => senderRowModel(message), [message]);
  const ref = modelled?.sessionRef ?? null;
  const known = useStore((s) => (ref === null ? undefined : sessionByRef(s.sessions, ref)));
  const sender = useMemo<SenderRowModel | null>(() => {
    if (!modelled || !known) return modelled;
    return {
      ...modelled,
      name: modelled.name === ref ? nameText(known.name)?.trim() || modelled.name : modelled.name,
      sessionId: known.session_id
    };
  }, [modelled, known, ref]);
  const sessionId = useStore((state) => state.currentSessionId);
  const workflowRef = sender?.workflowRef ?? null;
  const workflowName = useStore((s) =>
    workflowRef === null ? undefined : workflowTitle(s.messages, workflowRef)
  );
  if (!message || !sender || sender.kind === "agent") return null;

  if (workflowRef) {
    return sessionId === null ? null : (
      <WorkflowDelivery
        key={`${sessionId}:${workflowRef}`}
        workflowRef={workflowRef}
        sessionId={sessionId}
      />
    );
  }

  const Glyph = GLYPH[sender.kind];
  const name = workflowName ?? (sender.name.length > 0 && sender.name !== ref ? sender.name : null);
  const sentence = senderReportSentence(sender, name);
  const title =
    [sender.label, name, sender.contextLabel, sender.outcome, inlineLabel(sender.preview)]
      .filter((part): part is string => part !== null && part.length > 0)
      .join(", ") || reportSentenceText(sentence);
  const close = () => setOpen(false);
  const namedTitle = sender.name ? `${sender.label}, ${sender.name}` : sender.label;
  const leading = splitLeadingJson(sender.body);

  return (
    <>
      <div className={entryAnimation(message, "board-arrive")}>
        <EventLine
          lead={<Glyph size={ICON.SM} aria-hidden />}
          name={sentence.name}
          verb={sentence.verb}
          detail={sentence.why}
          tone={senderTone(sender.outcome)}
          title={title}
          expanded={open}
          messageId={id}
          onPress={() => setOpen(true)}
        />
      </div>
      <ReadingPeek
        open={open}
        onClose={close}
        layer="agent-report-peek"
        title={namedTitle}
        closeLabel="Close report"
        footer={senderDoor(sender, close)}
      >
        {leading === null ? (
          <Markdown content={sender.body} className="typeset-verbatim" />
        ) : (
          <>
            <CodeWell>{leading.json}</CodeWell>
            {leading.rest.trim() && (
              <Markdown content={leading.rest} className="typeset-verbatim" />
            )}
          </>
        )}
      </ReadingPeek>
    </>
  );
}

function senderDoor(sender: SenderRowModel, onClose: () => void): ReactNode {
  let label: string | undefined;
  let open: (() => Promise<unknown>) | undefined;
  if (sender.kind === "agent" && sender.sessionId !== null) {
    const id = sender.sessionId;
    label = "Open agent chat";
    open = () => navigateToSession(id);
  } else if (sender.kind === "agent" && sender.sessionRef !== null) {
    const sessionRef = sender.sessionRef;
    label = "Open agent chat";
    open = () => navigateToAppDestinationRef({ kind: "session", session_ref: sessionRef });
  } else if (sender.kind === "automation" && sender.taskId !== null) {
    const taskId = sender.taskId;
    label = "Open automation";
    open = () => navigateToAutomations(taskId);
  }
  if (label === undefined || open === undefined) return undefined;
  const navigate = open;
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={() => {
        onClose();
        void navigate();
      }}
    >
      {label}
    </Button>
  );
}
