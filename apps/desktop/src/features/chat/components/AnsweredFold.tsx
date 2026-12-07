import { Fragment, useCallback, type ReactNode } from "react";
import type { RunQuestion as Question } from "@arden-hq/protocol/runs";
import type { FocusChoice } from "@arden-hq/protocol/sessions/focus-choices";
import {
  continuityRecordKey,
  settledOutcome,
  type SettledOutcome
} from "@/components/domain/askAnswers";
import { AskStack } from "@/components/ui/AskShell";
import { ClampedText } from "@/components/ui/ClampedText";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import {
  SettledCard,
  SettledCardLine,
  SettledCardPart,
  SettledCardSection,
  SettledChoices,
  SettledStatus
} from "@/components/ui/SettledCard";
import { ChatGroupSource } from "@/domain/chat/ChatGroupSource";
import { chatGroupAttributes, sameChatGroup, type ChatGroupMark } from "@/domain/chat/chatGroups";
import {
  continuedElsewhere,
  numberedItems,
  questionGroupMark,
  questionPieces
} from "@/domain/run/answeredStretches";
import { observeChatSurfaceBoundaries } from "@/features/chat/lib/chatSurfaceBoundaries";
import { useStore } from "@/stores";
import { useFocusChoice } from "@/stores/focusChoices";
import { turnsContinuingWork } from "@/stores/transcript-display";
import { ChatDoorLine, MessageActionTray, MessageTimestamp, NewLineFor } from "./MessageActions";

function useQuestionMark(): (question: Question) => ChatGroupMark {
  const continuing = useStore((state) => turnsContinuingWork(state.order, state.transcriptDisplay));
  return useCallback(
    (question: Question) => questionGroupMark(question, continuing.has(question.turn_id)),
    [continuing]
  );
}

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
  const markOf = useQuestionMark();
  const pieces = questionPieces(questions, answeredElsewhere);
  const first = pieces[0]?.questions[0];
  const mark = first === undefined ? null : markOf(first);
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
  const markOf = useQuestionMark();
  return questions.map((question) => {
    const key = continuityRecordKey(question, continuity);
    const keys = key === undefined ? [] : [key];
    const mark = markOf(question);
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
    const outcome = settledOutcome(question);
    const name = nameOf(question);
    return (
      <Fragment key={question.question_id}>
        <NewLineFor recordKey={keys} />
        <ChatGroupSource mark={mark}>
          <SettledCard
            fresh={fresh}
            recordKeys={keys}
            tray={
              mark.until !== null && (
                <MessageActionTray aria-label="Message time">
                  <MessageTimestamp at={mark.until} />
                </MessageActionTray>
              )
            }
          >
            <SettledCardSection id={question.question_id}>
              {name !== undefined && (
                <SettledCardPart kind="task">
                  <p className="my-0 p-0 max-w-full truncate text-whisper type-meta" title={name}>
                    {name}
                  </p>
                </SettledCardPart>
              )}
              <SettledCardPart kind="question">
                <SettledCardLine status={statusOf(outcome)}>
                  <p className="my-0 text-muted type-chat-detail [text-wrap:pretty]">
                    <InlineMarkup text={question.content.prompt} />
                  </p>
                </SettledCardLine>
              </SettledCardPart>
              {outcome.kind === "picked" && (
                <SettledCardPart kind="chosen">
                  <SettledChoices labels={outcome.labels} />
                </SettledCardPart>
              )}
              {outcome.kind === "picked" && outcome.typed !== null && (
                <SettledCardPart kind="answer">
                  <TypedAnswer text={outcome.typed} />
                </SettledCardPart>
              )}
              {outcome.kind === "typed" && (
                <SettledCardPart kind="answer">
                  <TypedAnswer text={outcome.text} />
                </SettledCardPart>
              )}
            </SettledCardSection>
          </SettledCard>
        </ChatGroupSource>
      </Fragment>
    );
  });
}

function statusOf(outcome: SettledOutcome): ReactNode {
  switch (outcome.kind) {
    case "picked":
    case "typed":
      return undefined;
    case "done":
      return <SettledStatus done>{outcome.words}</SettledStatus>;
    case "quiet":
      return <SettledStatus done={false}>{outcome.words}</SettledStatus>;
  }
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

function TypedAnswer({ text }: { text: string }) {
  const items = numberedItems(text);
  return (
    <ClampedText lines={3} className="text-ink type-chat-detail [text-wrap:pretty]">
      {items === undefined ? (
        text
      ) : (
        <ol className="ask-fold__list">
          {items.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ol>
      )}
    </ClampedText>
  );
}
