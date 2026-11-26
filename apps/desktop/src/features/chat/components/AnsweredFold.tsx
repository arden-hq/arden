import { QUESTION_TEXT } from "@arden-hq/protocol/runs";
import { resolutionOf, timerOf } from "@/domain/run/runQuestion";
import { Button } from "@/components/ui/Button";
import { RUN_QUESTION_ANSWER_KIND } from "@/lib/protocolValues/runs";
import { startedGroupMark } from "@/domain/chat/chatGroups";
import { ChatGroupSource } from "@/domain/chat/ChatGroupSource";
import { Fragment, useRef, useState } from "react";
import clsx from "clsx";
import type { RunQuestion as Question } from "@arden-hq/protocol/runs";
import {
  ChoicePills,
  SettledCard,
  SettledCardSection,
  SettledCardPart,
  type ChoicePill
} from "@/components/ui/SettledCard";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import { answerText, chosenIds, continuityRecordKey } from "@/components/domain/askAnswers";
import { continuedElsewhere, numberedItems, timerTook } from "@/domain/run/answeredStretches";
import type { FocusChoice } from "@arden-hq/protocol/sessions/focus-choices";
import { useFocusChoice } from "@/stores/focusChoices";
import { MessageActionTray, MessageTimestamp } from "./MessageActions";
import { NewLineFor } from "./CommunicationRow";
import { ChatDoorLine } from "./ChatDoorLine";
import { useResizeObserver } from "@/lib/react/observeLayout";
import { FOCUS_CHOICE_STATUS, FOCUS_CHOICE_TARGET_KIND } from "@/lib/protocolValues/sessions";

export function AnsweredFold({
  questions,
  continuity,
  fresh,
  nameOf
}: {
  questions: readonly Question[];
  continuity: boolean;
  fresh: boolean;
  nameOf: (question: Question) => string | undefined;
}): React.JSX.Element[] {
  return questions.map((question) => {
    const key = continuityRecordKey(question, continuity);
    const keys = key === undefined ? [] : [key];
    if (continuedElsewhere(question)) {
      return (
        <ContinuedLine
          key={question.question_id}
          question={question}
          recordKeys={keys}
          fresh={fresh}
        />
      );
    }
    const at = answeredAt(question);
    return (
      <Fragment key={question.question_id}>
        <NewLineFor recordKey={keys} />
        <ChatGroupSource
          mark={startedGroupMark({
            runId: question.run_id,
            turnId: question.turn_id,
            at: Date.parse(question.created_at)
          })}
        >
          <div className="answered-question" data-reveal-scope>
            {at !== undefined && (
              <MessageActionTray aria-label="Message time">
                <MessageTimestamp at={Date.parse(at)} />
              </MessageActionTray>
            )}
            <SettledCard fresh={fresh} recordKeys={keys}>
              <AnsweredRow question={question} name={nameOf(question)} />
            </SettledCard>
          </div>
        </ChatGroupSource>
      </Fragment>
    );
  });
}

function ContinuedLine({
  question,
  recordKeys,
  fresh
}: {
  question: Question;
  recordKeys: readonly string[];
  fresh: boolean;
}) {
  const choice = useFocusChoice(question)?.value ?? null;
  return (
    <ChatGroupSource
      mark={startedGroupMark({
        runId: question.run_id,
        turnId: question.turn_id,
        at: Date.parse(question.created_at)
      })}
    >
      <ChatDoorLine
        verb="Continued in"
        sessionRef={
          choice?.status === FOCUS_CHOICE_STATUS.settled ? choice.result_session_ref : null
        }
        name={choice === null ? undefined : focusTargetName(choice.target)}
        recordKeys={recordKeys}
        fresh={fresh}
      />
    </ChatGroupSource>
  );
}

function focusTargetName(target: FocusChoice["target"]): string {
  return target.kind === FOCUS_CHOICE_TARGET_KIND.existing ? target.label : target.name;
}

function AnsweredRow({ question, name }: { question: Question; name: string | undefined }) {
  const typed = bubbleText(question);
  return (
    <SettledCardSection id={question.question_id}>
      {name !== undefined && (
        <SettledCardPart kind="task">
          <p className="ask-fold__task" title={name}>
            {name}
          </p>
        </SettledCardPart>
      )}
      <SettledCardPart kind="question">
        <p className="ask-fold__question">
          <InlineMarkup text={question.content.prompt} />
        </p>
      </SettledCardPart>
      <ChoicePills pills={offeredPills(question)} />
      {typed !== undefined && (
        <SettledCardPart kind="answer">
          <AnswerBubble text={typed} />
        </SettledCardPart>
      )}
    </SettledCardSection>
  );
}

function AnswerBubble({ text }: { text: string }) {
  const clamp = useRef<HTMLDivElement | null>(null);
  const [over, setOver] = useState(false);
  const [open, setOpen] = useState(false);
  useResizeObserver(
    clamp,
    () => {
      const el = clamp.current;
      // oxlint-disable-next-line arden/source-contracts -- a two-line pill whose "more" sits inline, a CSS line clamp
      if (el) setOver(el.scrollHeight > el.clientHeight + 2);
    },
    [text],
    { enabled: !open, beforePaint: true, immediate: true }
  );
  const items = numberedItems(text);
  return (
    <div
      className={clsx(
        "ask-fold__bubble",
        over && "ask-fold__bubble--over",
        open && "ask-fold__bubble--open"
      )}
    >
      <div ref={clamp} className="ask-fold__clamp">
        {items === undefined ? (
          text
        ) : (
          <ol className="ask-fold__list">
            {items.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ol>
        )}
      </div>
      <Button variant="bare" className="ask-fold__more" onClick={() => setOpen((value) => !value)}>
        {open ? "less" : "more"}
      </Button>
    </div>
  );
}

function offeredPills(question: Question): ChoicePill[] {
  const timer = timerOf(question);
  const chosen =
    timer !== undefined && timerTook(question) ? [timer.fallback_choice_id] : chosenIds(question);
  return question.content.choices.map((choice) => ({
    label: choice.label,
    chosen: chosen.includes(choice.id)
  }));
}

function bubbleText(question: Question): string | undefined {
  if (timerTook(question)) return undefined;
  const answer = resolutionOf(question)?.answer;
  if (answer?.kind === RUN_QUESTION_ANSWER_KIND.choice) return undefined;
  if (answer?.kind === RUN_QUESTION_ANSWER_KIND.choices)
    return answer.typed.kind === QUESTION_TEXT.given
      ? answer.typed.text.trim() || undefined
      : undefined;
  return answerText(question);
}

function answeredAt(question: Question): string | undefined {
  return (
    resolutionOf(question)?.resolved_at ??
    (timerTook(question) ? timerOf(question)?.expires_at : undefined)
  );
}
