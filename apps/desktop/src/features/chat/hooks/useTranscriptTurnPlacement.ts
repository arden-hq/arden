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

function selectTranscriptTurnPlacement({ order, transcriptDisplay: display }: State) {
  const held = placements.get(order);
  if (held?.display === display) return held;
  const next = {
    order,
    display,
    loaded: loadedTurns(order, display),
    turns: turnStarts(
      order.map((id) => {
        const row = display.get(id);
        return { turnId: row?.turnId ?? undefined, at: row?.groupMark.at ?? undefined };
      })
    )
  };
  placements.set(order, next);
  return next;
}

export function useTranscriptTurnPlacement() {
  return useStore(selectTranscriptTurnPlacement);
}
