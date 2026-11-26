import { Fragment, useCallback, type ReactNode } from "react";
import type { RunQuestion as Question } from "@arden-hq/protocol/runs";
import { AskStack } from "@/components/ui/AskShell";
import { continuityRecordKey } from "@/components/domain/askAnswers";
import { questionPieces, QUESTION_PIECE_KIND } from "@/domain/run/answeredStretches";
import { NewLineFor } from "./CommunicationRow";
import { AnsweredFold } from "./AnsweredFold";
import {
  chatGroupAttributes,
  sameChatGroup,
  startedGroupMark,
  type ChatGroupMark
} from "@/domain/chat/chatGroups";
import { observeChatSurfaceBoundaries } from "@/features/chat/lib/chatSurfaceBoundaries";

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
        pieces[0]?.kind === QUESTION_PIECE_KIND.answered || sameChatGroup(after, mark)
          ? undefined
          : ""
      }
    >
      {pieces.map((piece) => {
        if (piece.kind === QUESTION_PIECE_KIND.cards)
          return (
            <QuestionStack key={piece.key} questions={piece.questions} continuity={continuity}>
              {children}
            </QuestionStack>
          );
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

function QuestionStack({
  questions,
  continuity,
  children
}: {
  questions: readonly Question[];
  continuity: boolean;
  children: (question: Question) => ReactNode;
}) {
  if (questions.length === 0) return null;
  const rows = questions.map((question) => ({
    question,
    key: continuityRecordKey(question, continuity)
  }));
  return (
    <>
      <NewLineFor recordKey={rows[0]?.key} />
      <AskStack>
        {rows.map(({ question, key }, index) => (
          <Fragment key={question.question_id}>
            {index > 0 && <NewLineFor recordKey={key} />}
            {children(question)}
          </Fragment>
        ))}
      </AskStack>
    </>
  );
}
