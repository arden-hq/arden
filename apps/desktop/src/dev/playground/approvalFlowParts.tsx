import { useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";
import clsx from "clsx";
import type { ApprovalDecision } from "@/actions/approvals";
import { ApprovalDecisionRow } from "@/components/domain/ApprovalDecisionRow";
import { ArrowDown02, Calendar, ChevronDown, Clock, Mail } from "@/components/icons";
import { ApprovalSections } from "@/components/layout/ApprovalCardParts";
import { ComposerInputRow, ComposerLayout } from "@/components/layout/ComposerLayout";
import { MessageBox } from "@/components/layout/MessageBox";
import { Bubble, MessageContent } from "@/components/layout/MessageContent";
import { ApprovalMailDetails } from "@/components/ui/ApprovalMail";
import { CardHead } from "@/components/ui/CardParts";
import { Fact, FactList } from "@/components/ui/FactList";
import { Markdown } from "@/components/ui/Markdown";
import { RichTextField } from "@/components/ui/RichTextField";
import { RunDotLoader } from "@/components/ui/RunDotLoader";
import { SettledCard, SettledCardPart, SettledCardSection } from "@/components/ui/SettledCard";
import { ChatGroupSource } from "@/domain/chat/ChatGroupSource";
import { chatGroupAttributes, type ChatGroupMark } from "@/domain/chat/chatGroups";
import { chatRole } from "@/domain/chat/chatRole";
import { ComposerToolbar, type ComposerAction } from "@/features/chat/components/ComposerToolbar";
import { ICON } from "@/lib/theme/icons";
import {
  DEMO_MAIL,
  TURN_MARK,
  type DemoApproval,
  type ReceiptStatus,
  type Script,
  type Settlement
} from "./approvalFlowFixtures";

const NOOP = (): void => {};

export function DemoUser({
  text,
  ref,
  mark,
  fresh = false
}: {
  readonly text: string;
  readonly ref?: Ref<HTMLElement>;
  readonly mark?: ChatGroupMark;
  readonly fresh?: boolean;
}): React.JSX.Element {
  return (
    <article
      ref={ref}
      className={clsx("board-user group flex flex-col items-end", fresh && "board-arrive")}
      {...chatRole("user")}
      {...(mark === undefined ? {} : chatGroupAttributes(mark))}
    >
      <MessageBox>
        <MessageContent>
          <Bubble kind="user">
            <Markdown content={text} className="typeset-verbatim" />
          </Bubble>
        </MessageContent>
      </MessageBox>
    </article>
  );
}

export function DemoAssistant({
  text,
  phase,
  mark,
  fresh = false
}: {
  readonly text: string;
  readonly phase: "commentary" | "final";
  readonly mark?: ChatGroupMark;
  readonly fresh?: boolean;
}): React.JSX.Element {
  return (
    <article
      className={clsx(
        "board-assistant board-assistant--bubble group grid grid-cols-[minmax(0,1fr)] min-w-0",
        fresh && "animate-fade-in"
      )}
      {...chatRole("agent")}
      {...(mark === undefined ? {} : chatGroupAttributes(mark))}
      data-phase={phase}
    >
      <MessageBox>
        <Bubble kind="assistant">
          <div className="board-assistant__content" data-column="">
            <Markdown content={text} className="board-assistant__prose break-words" />
          </div>
        </Bubble>
      </MessageBox>
    </article>
  );
}

export function SettledTurn({
  user,
  answer
}: {
  readonly user: string;
  readonly answer: string;
}): React.JSX.Element {
  return (
    <section className="board-turn">
      <div className="board-phase" data-settled>
        <DemoUser text={user} />
        <DemoAssistant text={answer} phase="final" />
      </div>
    </section>
  );
}

const LIVE_ROW =
  "board-live-row relative col-span-full flex items-center gap-[var(--trail-gap)] w-full min-h-[var(--activity-row-height)] rounded-row text-start";
const LIVE_GLYPH =
  "board-live-row__glyph grid place-items-center size-[var(--trail-gutter)] flex-none text-muted";

export function LiveRow({
  script,
  onReview
}: {
  readonly script: Script;
  readonly onReview: (() => void) | undefined;
}): ReactNode {
  const { step, approvals } = script;
  if (step.kind === "done" || step.kind === "running") return null;
  if (step.kind === "asking") {
    const approval = approvals[step.index];
    if (approval === undefined) return null;
    return (
      <div className={LIVE_ROW} data-inset="live-row" data-active="true">
        <span className={LIVE_GLYPH}>
          <Clock size={ICON.SM} className="text-warn" />
        </span>
        <span className="board-trace-row__line">
          <span className="board-trace-row__verb dp-running-text">{approval.waitingVerb}</span>
          <span className="board-trace-row__detail">{approval.waitingDetail}</span>
        </span>
        {onReview && (
          <button
            type="button"
            className="ms-auto inline-flex flex-none items-center gap-1 p-0 type-meta font-medium tabular-nums text-warn whitespace-nowrap hover:underline hover:underline-offset-[3px]"
            title="Go to the card"
            onClick={onReview}
          >
            View approval
            <ArrowDown02 size={ICON.XS} aria-hidden />
          </button>
        )}
      </div>
    );
  }
  return (
    <div className={LIVE_ROW} data-inset="live-row" data-active="true">
      <span className={LIVE_GLYPH}>
        <RunDotLoader work="model" paused={false} />
      </span>
      <span className="board-live-row__label flex-initial min-w-0 truncate type-trail-active text-ink">
        <span className="truncate dp-running-text">Writing a reply</span>
      </span>
    </div>
  );
}

function ApprovalContext({
  approval,
  showFrom
}: {
  readonly approval: DemoApproval;
  readonly showFrom: boolean;
}): React.JSX.Element {
  if (approval.kind === "mail")
    return <ApprovalMailDetails mail={DEMO_MAIL} attachments={[]} showFrom={showFrom} />;
  return (
    <FactList>
      {approval.facts.map((fact) => (
        <Fact key={fact.label} label={fact.label}>
          {fact.value}
        </Fact>
      ))}
    </FactList>
  );
}

function NoteBubble({ text }: { readonly text: string }): React.JSX.Element {
  return (
    <div className="ask-fold__bubble">
      <div className="ask-fold__clamp">{text}</div>
    </div>
  );
}

export function DemoReceipt({
  approval,
  status,
  settlement
}: {
  readonly approval: DemoApproval;
  readonly status: ReceiptStatus;
  readonly settlement: Settlement;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const Glyph = approval.kind === "mail" ? Mail : Calendar;
  const note = settlement.reply?.mode === "note" ? settlement.reply.text : undefined;
  return (
    <ChatGroupSource mark={TURN_MARK}>
      <SettledCard fresh attributes={{ "data-receipt": approval.id }}>
        <SettledCardSection>
          <SettledCardPart kind="question">
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
              className="flex w-full min-w-0 items-center h-[1lh] p-0 text-left text-muted type-chat-detail rounded-row focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)]"
            >
              <span className="grid place-items-center size-[var(--trail-gutter)] flex-none me-2">
                <Glyph size={ICON.SM} aria-hidden />
              </span>
              <span className="min-w-0 truncate">
                {approval.subject},{" "}
                <span className={clsx(status === "running" && "dp-running-text")}>
                  {approval.words[status]}
                </span>
              </span>
              {status !== "running" && (
                <span className="ml-2 flex-none text-muted type-meta text-[length:var(--text-metadata)] tabular-nums whitespace-nowrap">
                  {approval.at}
                </span>
              )}
              <ChevronDown
                size={ICON.XS}
                aria-hidden
                className={clsx(
                  "ml-1.5 flex-none text-muted transition-transform duration-[var(--motion-snap)] ease-[var(--smooth-out)]",
                  open && "rotate-180"
                )}
              />
            </button>
          </SettledCardPart>
          {note !== undefined && (
            <SettledCardPart kind="answer">
              <NoteBubble text={note} />
            </SettledCardPart>
          )}
          {open && (
            <SettledCardPart kind="note">
              <div
                className="ps-[calc(var(--trail-gutter)+var(--space-2))] pt-1 [--approval-document-inset:0px] [&_.scroll-frame]:max-h-none"
                data-receipt-context
              >
                <ApprovalContext approval={approval} showFrom />
                {settlement.decision === "always" && (
                  <p className="my-0 pt-1 text-muted type-meta" data-receipt-standing>
                    {approval.standing}
                  </p>
                )}
              </div>
            </SettledCardPart>
          )}
        </SettledCardSection>
      </SettledCard>
    </ChatGroupSource>
  );
}

export function DemoApprovalCard({
  approval,
  index,
  total,
  live,
  onDecision
}: {
  readonly approval: DemoApproval;
  readonly index: number;
  readonly total: number;
  readonly live: boolean;
  readonly onDecision: (decision: ApprovalDecision) => void;
}): React.JSX.Element {
  const counter =
    total > 1 ? (
      <span className="flex-none tabular-nums">
        {index + 1} of {total}
      </span>
    ) : undefined;
  const isMail = approval.kind === "mail";
  return (
    <div
      aria-hidden={!live || undefined}
      inert={!live || undefined}
      data-approval-tool-id={approval.id}
      className={clsx(
        "board-approval-card surface-panel surface-radius-md approval-card overflow-hidden",
        isMail && "approval-document"
      )}
    >
      <div className="approval-card__heading">
        {isMail ? (
          <CardHead source="Email draft" trail={counter ?? DEMO_MAIL.from} />
        ) : (
          <CardHead
            title={<h3 className="chat-card-title text-ink">{approval.state.actions.headline}</h3>}
            trail={counter}
          />
        )}
      </div>
      <ApprovalDecisionRow
        approval={approval.state}
        disabled={!live}
        context={
          <ApprovalSections kind="details">
            <ApprovalContext approval={approval} showFrom={false} />
          </ApprovalSections>
        }
        onDecision={onDecision}
      />
    </div>
  );
}

function composerAction(working: boolean, pending: boolean, typed: boolean): ComposerAction {
  if (pending && typed) return "steer";
  return working ? "stop" : "send";
}

export function DemoComposer({
  working,
  pending,
  onReply
}: {
  readonly working: boolean;
  readonly pending: boolean;
  readonly onReply: (text: string) => boolean;
}): React.JSX.Element {
  const editor = useRef<HTMLDivElement>(null);
  const [typed, setTyped] = useState(false);
  const submit = () => {
    const field = editor.current;
    if (!field || !pending) return;
    if (!onReply(field.innerText)) return;
    field.textContent = "";
    setTyped(false);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    submit();
  };
  return (
    <form
      className={clsx(
        "board-composer surface-panel surface-radius-md relative",
        working && "is-working"
      )}
      data-thinking-state={working ? "waiting" : "idle"}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <ComposerLayout role="full">
        <div className="board-composer__body">
          <ComposerInputRow>
            <RichTextField
              ref={editor}
              aria-label="Message Arden"
              empty={!typed}
              placeholder={pending ? "Or reply with what to change" : "Message Arden"}
              onInput={(event) => setTyped((event.currentTarget.textContent ?? "").trim() !== "")}
              onKeyDown={onKeyDown}
              className="board-composer__input board-composer__editor min-w-0 flex-1 p-0 text-ink"
            />
          </ComposerInputRow>
          <ComposerToolbar
            onAttach={NOOP}
            action={composerAction(working, pending, typed)}
            sendDisabled={!typed || !pending}
            working={working}
            onStop={NOOP}
            onSteer={submit}
          />
        </div>
      </ComposerLayout>
    </form>
  );
}
