import { spaceIdOf } from "@arden-hq/protocol/sessions";
import { questionOptions } from "@/api/questions";
import { useMemo } from "react";
import type { RunQuestion } from "@arden-hq/protocol/runs";
import { openAsks } from "@/domain/task/asks";
import { isOnboardingChat } from "@/domain/chat/sessionPresentation";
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
  const { questions } = useQuestionScope(questionOptions({}));
  const sessions = useStore((s) => s.sessions);
  return useMemo(() => {
    const quiet = new Set(sessions.filter(isOnboardingChat).map((session) => session.session_id));
    const asks = openAsks(
      questions.filter((question) => !quiet.has(question.destination_session_id))
    );
    const spaceOfSession = new Map(
      sessions.map((row) => [row.session_id, spaceIdOf(row.space) ?? undefined])
    );
    const questionAsk = (question: RunQuestion): RailAsk => ({
      id: question.question_id,
      text: question.content.prompt,
      question,
      spaceId: spaceOfSession.get(question.destination_session_id),
      since: question.created_at
    });
    const all = asks.map(questionAsk);
    return {
      all,
      bySpace: groupBySpace(all)
    };
  }, [questions, sessions]);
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
