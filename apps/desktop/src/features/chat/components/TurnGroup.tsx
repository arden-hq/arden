import { memo, useEffect, useMemo, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import { loadTurnWork, retryTurnWork } from "@/actions/turnWork";
import { isConversationItem } from "@/domain/activity/trace";
import { useStore } from "@/stores";
import { activityOf } from "@/stores/activity-item";
import type { ActivityMessage } from "@/stores/types";
import { createKeyedSelector } from "@/lib/data/keyedSelector";
import { compareProjectedItems } from "@/stores/history-response";
import { recordRender } from "@/lib/dom/devRenderCounts";
import { TurnPhaseView, type WorkPagingProps } from "@/features/chat/components/TurnPhase";
import { buildTurnPhases, turnEnded, turnQuestionsPlace } from "@/features/chat/lib/turnPhases";
import { turnAnswerId } from "@/features/chat/lib/phaseEntryOrder";
import {
  type ConversationCard,
  conversationCardsOf
} from "@/features/chat/components/conversationCards";
import { createTurnDisplaySelector } from "@/stores/transcript-display";
import { selectTurnWork } from "@/stores/turn-work";
import { TurnQuestions } from "@/features/chat/components/ChatQuestions";
import { useContinuedTargets } from "@/features/chat/components/chatQuestionHooks";
import { repeatedDoors } from "@/domain/chat/sentDoors";
import { hasVisibleTurnWork } from "@/domain/chat/turnWorkVisibility";

const NO_IDS: readonly string[] = [];

function useRecordUpdates(name: string): void {
  const mounted = useRef(false);
  useEffect(() => {
    if (mounted.current) recordRender(name);
    mounted.current = true;
  });
}

export const TurnGroup = memo(function TurnGroup({
  turnId,
  userId,
  childIds
}: {
  turnId: string;
  userId: string | null;
  childIds: string[];
}) {
  useRecordUpdates(`TurnGroup:${turnId}`);
  const turn = useStore((state) => state.messages.get(turnId)?.turn);
  const ownerRole = useStore((state) => state.messages.get(turnId)?.role);
  const isDone = useStore((state) => !(state.running && state.currentTurnId === turnId));
  const sessionId = useStore((state) => state.currentSessionId);
  const {
    authorityBefore,
    page: hydratedPage,
    request: activeRequest
  } = useStore(useShallow((state) => selectTurnWork(state, turnId)));
  const hydratedWorkIds = hydratedPage?.ids ?? NO_IDS;
  const workLoading = activeRequest?.phase === "loading";
  const workError = activeRequest?.phase === "failed" ? activeRequest.error : null;
  const workLoaded = hydratedPage !== undefined || authorityBefore !== undefined;

  const showReasoning = useStore((state) => state.prefs.showReasoning);
  const candidateIds = useMemo(
    () => Array.from(new Set([...childIds, ...hydratedWorkIds])),
    [childIds, hydratedWorkIds]
  );
  const itemKeys = useStore(
    useShallow((state) =>
      candidateIds.flatMap((id) => {
        const message = state.messages.get(id);
        return [message?.role === "reasoning", message?.sourceIndex, message?.sourcePartIndex];
      })
    )
  );
  const turnItemIds = useMemo(
    () => orderedTurnItemIds(childIds, candidateIds, hydratedWorkIds, itemKeys, showReasoning),
    [childIds, candidateIds, hydratedWorkIds, itemKeys, showReasoning]
  );
  const selectDisplay = useMemo(() => createTurnDisplaySelector(turnItemIds), [turnItemIds]);
  const displayById = useStore((state) => selectDisplay(state.messages));
  const finalAssistantId = turnAnswerId(turnItemIds, (id) => displayById.get(id));
  const ended = turnEnded(isDone, turn);
  const phases = useMemo(
    () =>
      buildTurnPhases(
        turnId,
        userId ?? (ownerRole === "automation" ? turnId : null),
        turnItemIds,
        (id) => displayById.get(id),
        { ended, answered: finalAssistantId !== null }
      ),
    [displayById, ended, finalAssistantId, ownerRole, turnId, turnItemIds, userId]
  );
  const hasProjectedWork = useStore((state) =>
    phases.some((phase) =>
      phase.workIds.some((id) => {
        const message = state.messages.get(id);
        if (!message || message.role === "user") return false;
        if (message.role !== "activity") return true;
        return (message.activity?.items ?? []).some((item) => !isConversationItem(item));
      })
    )
  );
  const hasVisibleWork = hasVisibleTurnWork({ turn, showReasoning });
  const fallbackWorkPhaseKey =
    !hasProjectedWork && hasVisibleWork ? (phases[0]?.key ?? turnId) : null;
  const pagingOwnerKey =
    fallbackWorkPhaseKey ?? phases.find((phase) => phase.workIds.length > 0)?.key;

  const activities = useStore(
    useShallow((state) => turnItemIds.map((id) => activityOf(state.messages.get(id))))
  );
  const selectCards = useMemo(() => createKeyedSelector<readonly TurnCard[], CardsByMessage>(), []);
  const continuedIn = useContinuedTargets(turnId, userId);
  const cardsByMessageId = useMemo(() => {
    const turnCards = turnCardsOf(turnItemIds, activities, continuedIn);
    return selectCards(
      turnCards,
      turnCards.flatMap(({ messageId, card }) => [messageId, card.key, card.id, card.value]),
      cardsByMessage
    );
  }, [activities, continuedIn, selectCards, turnItemIds]);

  const needsRowsForPhases =
    isDone &&
    phases.length > 1 &&
    turn?.hasWork === true &&
    !hasProjectedWork &&
    !workLoaded &&
    !workLoading &&
    workError === null &&
    sessionId !== null;
  useEffect(() => {
    if (needsRowsForPhases) void loadTurnWork(turnId);
  }, [needsRowsForPhases, turnId]);
  const [ownerPaging, otherPaging] = useMemo(() => {
    const paging: Omit<WorkPagingProps, "owner"> = {
      loaded: workLoaded,
      loading: workLoading,
      error: workError,
      load: () => void loadTurnWork(turnId),
      retry: () => void retryTurnWork(turnId)
    };
    return [
      { ...paging, owner: true },
      { ...paging, owner: false }
    ];
  }, [turnId, workError, workLoaded, workLoading]);

  const questionsAt = turnQuestionsPlace({
    done: isDone,
    stretchEnds: phases.map((_, index) => index),
    phaseCount: phases.length
  });

  return (
    <section className="board-turn" data-turn-id={turnId} data-active={isDone ? undefined : "true"}>
      {phases.map((phase, index) => (
        <TurnPhaseView
          key={phase.key}
          turnId={turnId}
          phase={phase}
          fallbackHasWork={fallbackWorkPhaseKey === phase.key}
          cardsByMessageId={cardsByMessageId}
          finalAssistantId={finalAssistantId}
          physicalTurnDone={isDone}
          workPaging={pagingOwnerKey === phase.key ? ownerPaging : otherPaging}
          hideOwner={false}
          drawsTurnQuestions={questionsAt.kind === "stretch" && questionsAt.index === index}
          userId={userId}
        />
      ))}
      {questionsAt.kind === "after" && <TurnQuestions turnId={turnId} userId={userId} />}
    </section>
  );
});

function orderedTurnItemIds(
  childIds: readonly string[],
  candidateIds: readonly string[],
  hydratedWorkIds: readonly string[],
  itemKeys: readonly (boolean | number | undefined)[],
  showReasoning: boolean
): string[] {
  const hydrated = new Set(hydratedWorkIds);
  const children = new Set(childIds);
  const entries = candidateIds.flatMap((id, index) => {
    const isReasoning = itemKeys[index * 3] === true;
    if (!showReasoning && isReasoning && hydrated.has(id) && !children.has(id)) return [];
    return [
      {
        id,
        sourceIndex: itemKeys[index * 3 + 1] as number | undefined,
        sourcePartIndex: itemKeys[index * 3 + 2] as number | undefined
      }
    ];
  });
  if (hydrated.size === 0) return entries.map((entry) => entry.id);
  return entries.sort((left, right) => compareProjectedItems(left, right)).map((entry) => entry.id);
}

interface TurnCard {
  readonly messageId: string;
  readonly card: ConversationCard;
}
type CardsByMessage = ReadonlyMap<string, readonly ConversationCard[]>;

function turnCardsOf(
  itemIds: readonly string[],
  activities: ReadonlyArray<ActivityMessage["activity"] | undefined>,
  continuedIn: ReadonlySet<string>
): TurnCard[] {
  const items = itemIds.flatMap((messageId, index) =>
    (activities[index]?.items ?? []).map((item) => ({ messageId, item }))
  );
  const repeated = repeatedDoors(
    items.flatMap(({ item }) =>
      item.chatSent === undefined ? [] : [{ id: item.id, sessionRef: item.chatSent.sessionRef }]
    ),
    continuedIn
  );
  return items.flatMap(({ messageId, item }) =>
    repeated.has(item.id) ? [] : conversationCardsOf(item).map((card) => ({ messageId, card }))
  );
}

function cardsByMessage(cards: readonly TurnCard[]): CardsByMessage {
  const byMessage = new Map<string, ConversationCard[]>();
  for (const { messageId, card } of cards) {
    const current = byMessage.get(messageId) ?? [];
    current.push(card);
    byMessage.set(messageId, current);
  }
  return byMessage;
}
