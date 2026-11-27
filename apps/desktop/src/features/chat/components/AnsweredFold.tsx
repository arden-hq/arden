import clsx from "clsx";
import { Fragment, useCallback, useRef, useState, type ReactNode } from "react";
import {
  QUESTION_TEXT,
  RUN_QUESTION_ANSWER as RUN_QUESTION_ANSWER_KIND,
  type RunQuestion as Question
} from "@arden-hq/protocol/runs";
import type { FocusChoice } from "@arden-hq/protocol/sessions/focus-choices";
import { answerText, chosenIds, continuityRecordKey } from "@/components/domain/askAnswers";
import { AskStack } from "@/components/ui/AskShell";
import { Button } from "@/components/ui/Button";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import {
  ChoicePills,
  SettledCard,
  SettledCardPart,
  SettledCardSection,
  type ChoicePill
} from "@/components/ui/SettledCard";
import { ChatGroupSource } from "@/domain/chat/ChatGroupSource";
import {
  chatGroupAttributes,
  sameChatGroup,
  startedGroupMark,
  type ChatGroupMark
} from "@/domain/chat/chatGroups";
import {
  continuedElsewhere,
  numberedItems,
  questionPieces,
  timerTook
} from "@/domain/run/answeredStretches";
import { resolutionOf, timerOf } from "@/domain/run/runQuestion";
import { observeChatSurfaceBoundaries } from "@/features/chat/lib/chatSurfaceBoundaries";
import { useResizeObserver } from "@/lib/react/observeLayout";
import { useFocusChoice } from "@/stores/focusChoices";
import { ChatDoorLine, MessageActionTray, MessageTimestamp, NewLineFor } from "./MessageActions";

export function QuestionTimeline({
  questions,
  continuity,
  heldApart,
  answeredElsewhere,
  nameOf,
  after,
  children
}: {
  questions: readonly Question[];
  after?: ChatGroupMark | null | undefined;
  continuity: boolean;
  heldApart: ReadonlySet<string>;
  answeredElsewhere: ReadonlySet<string>;
  nameOf: (question: Question) => string | undefined;
  children: (question: Question) => ReactNode;
}): React.JSX.Element | null {
  const pieces = questionPieces(questions, answeredElsewhere);
  const first = pieces[0]?.questions[0];
  const mark: ChatGroupMark | null =
    first === undefined
      ? null
      : startedGroupMark({
          runId: first.run_id,
          turnId: first.turn_id,
          at: Date.parse(first.created_at)
        });
  const attach = useCallback((node: HTMLDivElement | null) => {
    if (node === null || node.closest(".chat-row") !== null) return;
    return observeChatSurfaceBoundaries(node);
  }, []);
  if (pieces.length === 0) return null;
  return (
    <div
      ref={attach}
      className="ask-timeline"
      {...(mark === null ? {} : chatGroupAttributes(mark))}
      data-group-break={
        pieces[0]?.kind === "answered" || sameChatGroup(after, mark) ? undefined : ""
      }
    >
      {pieces.map((piece) => {
        if (piece.kind === "cards") {
          const rows = piece.questions.map((question) => ({
            question,
            key: continuityRecordKey(question, continuity)
          }));
          return (
            <Fragment key={piece.key}>
              <NewLineFor recordKey={rows[0]?.key} />
              <AskStack>
                {rows.map(({ question, key }, index) => (
                  <Fragment key={question.question_id}>
                    {index > 0 && <NewLineFor recordKey={key} />}
                    {children(question)}
                  </Fragment>
                ))}
              </AskStack>
            </Fragment>
          );
        }
        return (
          <AnsweredFold
            key={piece.key}
            questions={piece.questions}
            continuity={continuity}
            fresh={piece.questions.some((question) => heldApart.has(question.question_id))}
            nameOf={nameOf}
          />
        );
      })}
    </div>
  );
}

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
    const mark = startedGroupMark({
      runId: question.run_id,
      turnId: question.turn_id,
      at: Date.parse(question.created_at)
    });
    if (continuedElsewhere(question)) {
      return (
        <ContinuedLine
          key={question.question_id}
          question={question}
          mark={mark}
          recordKeys={keys}
          fresh={fresh}
        />
      );
    }
    const at =
      resolutionOf(question)?.resolved_at ??
      (timerTook(question) ? timerOf(question)?.expires_at : undefined);
    const typed = bubbleText(question);
    const name = nameOf(question);
    return (
      <Fragment key={question.question_id}>
        <NewLineFor recordKey={keys} />
        <ChatGroupSource mark={mark}>
          <div className="w-fit max-w-full" data-reveal-scope>
            {at !== undefined && (
              <MessageActionTray aria-label="Message time">
                <MessageTimestamp at={Date.parse(at)} />
              </MessageActionTray>
            )}
            <SettledCard fresh={fresh} recordKeys={keys}>
              <SettledCardSection id={question.question_id}>
                {name !== undefined && (
                  <SettledCardPart kind="task">
                    <p
                      className="my-0 p-0 max-w-full truncate text-muted [font:var(--type-meta)]"
                      title={name}
                    >
                      {name}
                    </p>
                  </SettledCardPart>
                )}
                <SettledCardPart kind="question">
                  <p className="my-0 text-muted [font:var(--type-chat-detail)] [text-wrap:pretty]">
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
            </SettledCard>
          </div>
        </ChatGroupSource>
      </Fragment>
    );
  });
}

function ContinuedLine({
  question,
  mark,
  recordKeys,
  fresh
}: {
  question: Question;
  mark: ChatGroupMark;
  recordKeys: readonly string[];
  fresh: boolean;
}) {
  const choice = useFocusChoice(question)?.value ?? null;
  const focusTargetName = (target: FocusChoice["target"]) =>
    target.kind === "existing" ? target.label : target.name;
  return (
    <ChatGroupSource mark={mark}>
      <ChatDoorLine
        verb="Continued in"
        sessionRef={choice?.status === "settled" ? choice.result_session_ref : null}
        name={choice === null ? undefined : focusTargetName(choice.target)}
        recordKeys={recordKeys}
        fresh={fresh}
      />
    </ChatGroupSource>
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
