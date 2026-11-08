import { useMemo } from "react";
import type { RunQuestion } from "@arden-hq/protocol/runs";
import { asksOf } from "@/domain/task/asks";
import { isOnboardingChat } from "@/domain/chat/sessionPresentation";
import { useWorkCollection } from "@/hooks/useWorkCollection";
import { useStore } from "@/stores";
import { useQuestionScope } from "@/stores/questions";

export interface RailAsk {
  readonly id: string;
  readonly text: string;
  readonly question: RunQuestion;
  readonly spaceId: string | undefined;
  readonly since: string;
}

interface RailAsks {
  readonly all: readonly RailAsk[];
  readonly bySpace: ReadonlyMap<string, readonly RailAsk[]>;
}

export function useRailAsks(): RailAsks {
  const { questions } = useQuestionScope({});
  const work = useWorkCollection();
  const sessions = useStore((s) => s.sessions);
  return useMemo(() => {
    const quiet = new Set(sessions.filter(isOnboardingChat).map((session) => session.session_id));
    const asks = asksOf(
      work.items,
      questions.filter((question) => !quiet.has(question.destination_session_id))
    );
    const spaceOfSession = new Map(
      sessions.map((row) => [row.session_id, row.space_id ?? undefined])
    );
    const questionAsk = (question: RunQuestion): RailAsk => ({
      id: question.question_id,
      text: question.content.prompt,
      question,
      spaceId: spaceOfSession.get(question.destination_session_id),
      since: question.created_at
    });
    const all: RailAsk[] = [
      ...asks.asked.map(questionAsk),
      ...asks.looseQuestions.map(questionAsk)
    ];
    return {
      all,
      bySpace: groupBySpace(all)
    };
  }, [questions, sessions, work.items]);
}

function groupBySpace<T extends { readonly spaceId: string | undefined }>(
  list: readonly T[]
): ReadonlyMap<string, readonly T[]> {
  const bySpace = new Map<string, T[]>();
  for (const entry of list) {
    if (entry.spaceId === undefined) continue;
    bySpace.set(entry.spaceId, [...(bySpace.get(entry.spaceId) ?? []), entry]);
  }
  return bySpace;
}
