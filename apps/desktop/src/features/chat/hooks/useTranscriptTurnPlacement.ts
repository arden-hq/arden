import { useStore, type State } from "@/stores";
import { turnStarts } from "@/domain/chat/proposalPlacement";
import { loadedTurns } from "@/lib/navigation/chatLanding";

const placements = new WeakMap<
  State["order"],
  {
    readonly order: State["order"];
    readonly display: State["transcriptDisplay"];
    readonly loaded: ReturnType<typeof loadedTurns>;
    readonly turns: ReturnType<typeof turnStarts>;
  }
>();

export function selectTranscriptTurnPlacement({
  order,
  transcriptDisplay: display
}: State): UseTranscriptTurnPlacementResult {
  const held = placements.get(order);
  if (held?.display === display) return held;
  const next = {
    order,
    display,
    loaded: loadedTurns(order, display),
    turns: turnStarts(
      order.map((id) => {
        const row = display.get(id);
        return { turnId: row?.turnId ?? null, at: row?.groupMark.at ?? null };
      })
    )
  };
  placements.set(order, next);
  return next;
}

export type UseTranscriptTurnPlacementResult = {
  readonly order: State["order"];
  readonly display: State["transcriptDisplay"];
  readonly loaded: ReturnType<typeof loadedTurns>;
  readonly turns: ReturnType<typeof turnStarts>;
};

export function useTranscriptTurnPlacement(): UseTranscriptTurnPlacementResult {
  return useStore(selectTranscriptTurnPlacement);
}
