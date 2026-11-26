import type { LoadFailureKind } from "@/components/domain/LoadFailure";
import { type PlacedProposals, PROPOSAL_PLACE_KIND } from "@/domain/chat/proposalPlacement";
import { continuedElsewhere } from "@/domain/run/answeredStretches";
import {
  asksUnderTurn,
  turnsHostingBlocks,
  type DrawnQuestion
} from "@/lib/navigation/chatLanding";
import { useOpenedChatRefs } from "@/stores/focusChoices";
import type { SpaceWorkPage } from "@arden-hq/protocol/spaces/work";
import type { RunApproval, RunQuestion as Question } from "@arden-hq/protocol/runs";
import { createContext, useContext, useMemo } from "react";
import { createStore, useStore as useStoreApi, type StoreApi } from "zustand";
import { useShallow } from "zustand/react/shallow";

export interface ChatLoadFailure {
  kind: LoadFailureKind;
  retry: () => void;
}

export interface ChatWorkState {
  sessionId: string;
  spaceId: string | null;
  page: SpaceWorkPage | null;
  mutable: boolean;
  questions: readonly Question[];
  questionsReady: boolean;
  questionsLoaded: boolean;
  initialTimelineRead: boolean;
  drawn: readonly DrawnQuestion[];
  settledSeenThrough: number | null | undefined;
  heldApart: ReadonlySet<string>;
  quiet: boolean;
  proposals: readonly PlacedProposals[];
  proposalsMutable: boolean;
  loadFailures: readonly ChatLoadFailure[];
}

export const ChatWork = createContext<StoreApi<ChatWorkState | null> | null>(null);

const NO_WORK = createStore<ChatWorkState | null>(() => null);

export function useChatWork<T>(select: (work: ChatWorkState | null) => T): T {
  return useStoreApi(useContext(ChatWork) ?? NO_WORK, select);
}

const NO_IDS: readonly string[] = [];
export function approvalsDestinedHere<
  Approval extends Pick<RunApproval, "destination_session_id" | "session_id">
>(sessionId: string, approvals: readonly Approval[]): readonly Approval[] {
  return approvals.filter(
    (approval) => approval.destination_session_id === sessionId && approval.session_id !== sessionId
  );
}

export function useTurnsHostingBlocks(): ReadonlySet<string> {
  const turns = useChatWork(
    useShallow((work) =>
      work === null
        ? []
        : [
            ...turnsHostingBlocks(work.drawn),
            ...work.proposals.flatMap((group) =>
              group.place.kind === PROPOSAL_PLACE_KIND.turn ? [group.place.turnKey] : []
            )
          ]
    )
  );
  return useMemo(() => new Set(turns), [turns]);
}

export function useContinuedTargets(turnId: string, userId: string | null): ReadonlySet<string> {
  const continued = useChatWork(
    useShallow((work) =>
      work === null
        ? NO_IDS
        : asksUnderTurn(work.drawn, turnId, userId).flatMap((item) =>
            continuedElsewhere(item.question) ? [item.question.question_id] : []
          )
    )
  );
  const refs = useOpenedChatRefs(continued);
  return useMemo(() => new Set(refs), [refs]);
}

export function useSettledSeenThrough(): number | null | undefined {
  return useChatWork((work) => work?.settledSeenThrough);
}

export const NO_HELD: ReadonlySet<string> = new Set();

export function useHeldApart(): ReadonlySet<string> {
  return useChatWork((work) => work?.heldApart ?? NO_HELD);
}
