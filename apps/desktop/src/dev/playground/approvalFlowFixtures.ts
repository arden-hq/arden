import { useState } from "react";
import {
  APPROVAL_ACTION_DECISION,
  APPROVAL_ACTION_KIND,
  APPROVAL_ALTERNATIVE,
  APPROVAL_CARD_DETAIL
} from "@arden-hq/protocol/chat";
import { DECISION_WORD } from "@arden-hq/protocol/permissions";
import type { ApprovalDecision } from "@/actions/approvals";
import type { MailDetail } from "@/components/ui/ApprovalMail";
import type { ChatGroupMark } from "@/domain/chat/chatGroups";
import { useTimerSlot } from "@/lib/react/useTimeout";
import type { ApprovalState } from "@/stores/activity-types";

const TOOL_RUN_MS = 900;
const ANSWER_MS = 700;
const TURN_AT = Date.parse("2026-12-05T10:41:00Z");

export type Decision = "approve" | "always" | "deny";
export type ReplyMode = "bubble" | "note";
type ApprovalKind = "mail" | "event";

export interface Reply {
  readonly text: string;
  readonly mode: ReplyMode;
}

export interface Settlement {
  readonly decision: Decision;
  readonly reply: Reply | undefined;
}

interface DemoFact {
  readonly label: string;
  readonly value: string;
}

interface OutcomeWords {
  readonly running: string;
  readonly done: string;
  readonly denied: string;
  readonly notDone: string;
}

export interface DemoApproval {
  readonly id: string;
  readonly kind: ApprovalKind;
  readonly state: ApprovalState;
  readonly waitingVerb: string;
  readonly waitingDetail: string;
  readonly subject: string;
  readonly words: OutcomeWords;
  readonly standing: string;
  readonly at: string;
  readonly facts: readonly DemoFact[];
}

export const TURN_MARK: ChatGroupMark = {
  runId: "demo-run",
  turnId: "demo-turn",
  at: TURN_AT,
  until: null,
  continues: false
};

function approvalState({
  toolId,
  toolName,
  action,
  headline,
  primary
}: {
  readonly toolId: string;
  readonly toolName: string;
  readonly action: string;
  readonly headline: string;
  readonly primary: string;
}): ApprovalState {
  return {
    toolId,
    toolName,
    presentation: null,
    path: null,
    diff: null,
    preview: null,
    status: "pending",
    source: null,
    askedAt: "2026-12-05T10:41:00Z",
    runId: null,
    sessionId: null,
    action,
    rulePlaces: [],
    canAttachFolderToSpace: false,
    work: null,
    actions: {
      kind: APPROVAL_ACTION_KIND.permission,
      headline,
      primary: { label: primary, decision: APPROVAL_ACTION_DECISION.approve },
      reject: { label: DECISION_WORD.deny, decision: APPROVAL_ACTION_DECISION.reject },
      standing: [
        { label: DECISION_WORD.alwaysAllow, decision: APPROVAL_ACTION_DECISION.alwaysAllow }
      ],
      alternative: { kind: APPROVAL_ALTERNATIVE.none },
      editable: false,
      allows_shortcut: false,
      detail: { kind: APPROVAL_CARD_DETAIL.none }
    }
  };
}

export const DEMO_MAIL: MailDetail = {
  kind: APPROVAL_CARD_DETAIL.mail,
  from: "alex@northstar.co",
  to: ["maya@northstar.co"],
  cc: [],
  subject: "Q3 launch checklist and Friday dry run",
  body: "Hi Maya,\n\nHere’s the updated QA sign-off list for the Q3 launch. Could you go through it before Friday’s dry run?\n\nThanks,\nAlex",
  edit: null
};

const MAIL_APPROVAL: DemoApproval = {
  id: "demo-mail",
  kind: "mail",
  state: approvalState({
    toolId: "demo-mail",
    toolName: "mail_send",
    action: "Send email",
    headline: "Send email to Maya Lin",
    primary: "Send"
  }),
  waitingVerb: "Waiting to send",
  waitingDetail: "email to Maya Lin",
  subject: "Email to Maya Lin",
  words: { running: "sending", done: "sent", denied: "denied", notDone: "not sent" },
  standing: "Future emails to Maya Lin won’t ask.",
  at: "10:42",
  facts: []
};

const EVENT_FACTS: readonly DemoFact[] = [
  { label: "Title", value: "Q3 launch dry run" },
  { label: "When", value: "Fri, Dec 11, 9:30–10:00" },
  { label: "Where", value: "Google Meet" },
  { label: "Guests", value: "Maya Lin, Dev Patel" },
  { label: "Calendar", value: "Work" },
  { label: "Notes", value: "Walk the QA sign-off list, then make the go or no-go call." }
];

const EVENT_APPROVAL: DemoApproval = {
  id: "demo-event",
  kind: "event",
  state: approvalState({
    toolId: "demo-event",
    toolName: "calendar_create",
    action: "Create event",
    headline: "Add “Q3 launch dry run” to your calendar",
    primary: "Create and invite"
  }),
  waitingVerb: "Waiting to create",
  waitingDetail: "Q3 launch dry run",
  subject: "Q3 launch dry run",
  words: { running: "creating", done: "created", denied: "denied", notDone: "not created" },
  standing: "Future events on your Work calendar won’t ask.",
  at: "10:43",
  facts: EVENT_FACTS
};

export const APPROVALS_ONE: readonly DemoApproval[] = [MAIL_APPROVAL];
export const APPROVALS_TWO: readonly DemoApproval[] = [MAIL_APPROVAL, EVENT_APPROVAL];

export const REPLY_PRESET = "Attach the release notes too, and cc Dev.";

export const EARLIER_TURNS: readonly { readonly user: string; readonly answer: string }[] = [
  {
    user: "Who’s on the hook for QA sign-off this time?",
    answer:
      "Maya Lin owns QA sign-off for Q3. Dev Patel covers release notes, and you run the dry run."
  },
  {
    user: "Is the launch still Monday?",
    answer:
      "Yes. The launch is Monday at 10:00, and the go or no-go call is Friday after the dry run."
  },
  {
    user: "Pull up the Q3 launch notes.",
    answer: "Found **Q3 launch notes** in Launch. It lists 14 items and 12 of them are done."
  },
  {
    user: "What’s still open before Friday?",
    answer:
      "Two things. Maya still needs the updated QA sign-off list, and the 30-minute dry run isn’t on the calendar yet."
  }
];

export function askText(count: number): string {
  return count === 2
    ? "Send Maya the checklist and book the dry run for Friday morning."
    : "Send Maya the updated checklist.";
}

export function commentaryText(count: number): string {
  return count === 2
    ? "I drafted the email to Maya with the QA sign-off list and set the dry run for Friday at 9:30. Approve each and I’ll go ahead."
    : "I drafted the email to Maya with the QA sign-off list. Approve it and I’ll send it.";
}

function repliedText(approval: DemoApproval, skipped: boolean): string {
  const held =
    approval.kind === "mail"
      ? "Okay, I didn’t send it. I’ll redo the draft with your note and show you before it goes out."
      : "Okay, I left the dry run off the calendar. I’ll change it with your note and ask again.";
  return skipped ? `${held} I’ll hold the dry run until then too.` : held;
}

export function replyText(
  approvals: readonly DemoApproval[],
  settlements: readonly Settlement[]
): string {
  const replied = settlements.findIndex((settlement) => settlement.reply !== undefined);
  const said = settlements.flatMap((settlement, index) => {
    const approval = approvals[index];
    if (approval === undefined) return [];
    if (settlement.reply !== undefined)
      return [repliedText(approval, replied < approvals.length - 1)];
    const denied = settlement.decision === "deny";
    if (approval.kind === "mail")
      return [
        denied
          ? "I didn’t send the email. The draft is still here if you want to change it."
          : "Sent the checklist to Maya, so she has the QA sign-off list before Friday."
      ];
    return [
      denied
        ? "I left the dry run off the calendar."
        : "The dry run is on the calendar for Friday at 9:30 and Dev is invited."
    ];
  });
  return said.join(" ");
}

type Step =
  | { readonly kind: "asking"; readonly index: number }
  | { readonly kind: "running"; readonly index: number }
  | { readonly kind: "answering" }
  | { readonly kind: "done" };

export type ReceiptStatus = "running" | "done" | "denied" | "notDone";

export interface Script {
  readonly approvals: readonly DemoApproval[];
  readonly step: Step;
  readonly settlements: readonly Settlement[];
  readonly decide: (index: number, decision: Decision) => void;
  readonly reply: (text: string, mode: ReplyMode) => boolean;
}

export function decisionOf(decision: ApprovalDecision): Decision {
  switch (decision) {
    case APPROVAL_ACTION_DECISION.reject:
      return "deny";
    case APPROVAL_ACTION_DECISION.approve:
      return "approve";
    case APPROVAL_ACTION_DECISION.alwaysAllow:
    case APPROVAL_ACTION_DECISION.alwaysAllowEverywhere:
    case APPROVAL_ACTION_DECISION.allowForSpace:
      return "always";
  }
}

export function receiptStatus(step: Step, settlement: Settlement, index: number): ReceiptStatus {
  if (settlement.reply !== undefined) return "notDone";
  if (settlement.decision === "deny") return "denied";
  return step.kind === "running" && step.index === index ? "running" : "done";
}

export function useApprovalScript(approvals: readonly DemoApproval[]): Script {
  const [step, setStep] = useState<Step>({ kind: "asking", index: 0 });
  const [settlements, setSettlements] = useState<readonly Settlement[]>([]);
  const timer = useTimerSlot();

  const answer = () => {
    setStep({ kind: "answering" });
    timer.start(ANSWER_MS, () => setStep({ kind: "done" }));
  };

  const advance = (index: number) => {
    const next = index + 1;
    if (next < approvals.length) {
      setStep({ kind: "asking", index: next });
      return;
    }
    answer();
  };

  const decide = (index: number, decision: Decision) => {
    if (step.kind !== "asking" || step.index !== index) return;
    setSettlements((list) => [...list, { decision, reply: undefined }]);
    if (decision === "deny") {
      advance(index);
      return;
    }
    setStep({ kind: "running", index });
    timer.start(TOOL_RUN_MS, () => advance(index));
  };

  const reply = (text: string, mode: ReplyMode) => {
    const said = text.trim();
    if (step.kind !== "asking" || said === "") return false;
    setSettlements((list) => [...list, { decision: "deny", reply: { text: said, mode } }]);
    answer();
    return true;
  };

  return { approvals, step, settlements, decide, reply };
}
