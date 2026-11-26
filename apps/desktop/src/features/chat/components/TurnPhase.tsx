import { memo } from "react";
import { InlineError } from "@/components/ui/InlineError";
import { Message } from "@/features/chat/components/Message";
import { ConversationCardView } from "@/features/chat/components/ConversationCard";
import type { ConversationCard } from "@/features/chat/components/conversationCards";
import { TurnQuestions } from "@/features/chat/components/ChatQuestions";
import { type TurnPhase, TURN_PHASE_ENTRY_KIND } from "@/features/chat/lib/turnPhases";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
export interface WorkPagingProps {
  readonly owner: boolean;
  readonly loaded: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly load: () => void;
  readonly retry: () => void;
}

export const TurnPhaseView = memo(function TurnPhaseView({
  turnId,
  phase,
  finalAssistantId,
  physicalTurnDone,
  cardsByMessageId,
  workPaging,
  fallbackHasWork,
  hideOwner,
  drawsTurnQuestions = false,
  userId = null
}: {
  readonly turnId: string;
  readonly phase: TurnPhase;
  readonly fallbackHasWork: boolean;
  readonly cardsByMessageId: ReadonlyMap<string, readonly ConversationCard[]>;
  readonly finalAssistantId: string | null;
  readonly physicalTurnDone: boolean;
  readonly workPaging: WorkPagingProps;
  readonly hideOwner?: boolean | undefined;
  readonly drawsTurnQuestions?: boolean | undefined;
  readonly userId?: string | null | undefined;
}) {
  useAsyncWork(() => {
    if (
      workPaging.owner &&
      fallbackHasWork &&
      !workPaging.loaded &&
      !workPaging.loading &&
      workPaging.error === null
    )
      workPaging.load();
  }, [fallbackHasWork, workPaging]);
  return (
    <div
      className="board-phase"
      data-turn-phase-id={phase.key}
      data-settled={physicalTurnDone || undefined}
      data-work-state={workPaging.owner ? "owner" : "other"}
      data-work-loading={workPaging.loading || undefined}
      data-work-loaded={workPaging.loaded || undefined}
      data-work-needed={fallbackHasWork || undefined}
      data-work-failed={workPaging.error !== null || undefined}
    >
      {phase.ownerId && !hideOwner && <Message id={phase.ownerId} />}
      {phase.entries.flatMap((entry) => {
        if (entry.kind === TURN_PHASE_ENTRY_KIND.message)
          return [
            <Message
              key={entry.id}
              id={entry.id}
              isFinal={physicalTurnDone && entry.id === finalAssistantId}
            />
          ];
        return entry.ids.flatMap((id) => [
          <Message key={id} id={id} />,
          ...(cardsByMessageId.get(id) ?? []).map((card) => (
            <ConversationCardView key={`card:${card.id}`} card={card} messageId={id} />
          ))
        ]);
      })}
      {workPaging.owner && workPaging.error && (
        <InlineError onRetry={workPaging.retry}>Couldn’t load earlier results.</InlineError>
      )}
      {drawsTurnQuestions && <TurnQuestions turnId={turnId} userId={userId} />}
    </div>
  );
});
