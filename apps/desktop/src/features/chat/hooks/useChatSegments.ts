import type { MessageSegment } from "@/domain/chat/messageSegments";
import { useMemo } from "react";
import { type Role } from "@/stores";
import { visibleMessageIds } from "@/domain/chat/messageVisibility";
import {
  createMessageSegmentsSelector,
  messageSegmentHasContent
} from "@/domain/chat/messageSegments";
import { useTurnsHostingBlocks } from "@/features/chat/components/chatQuestionHooks";
import type { State } from "@/stores/types";

export function useChatSegments({
  order,
  transcriptDisplay,
  running,
  currentTurnId
}: {
  order: string[];
  transcriptDisplay: State["transcriptDisplay"];
  running: boolean;
  currentTurnId: string | null;
}): {
  visibleOrder: readonly string[];
  hostingTurns: ReadonlySet<string>;
  segments: MessageSegment[];
  displaySegments: MessageSegment[];
} {
  const {
    roles,
    durableTurnIds,
    hiddenPromptFlags,
    startsTurnFlags,
    automationPromptFlags,
    arrivalFlags,
    contentFlags,
    correspondenceFlags
  } = useMemo(() => {
    const roles: Array<Role | null> = [];
    const durableTurnIds: Array<string | null> = [];
    const hiddenPromptFlags: boolean[] = [];
    const startsTurnFlags: boolean[] = [];
    const automationPromptFlags: boolean[] = [];
    const arrivalFlags: boolean[] = [];
    const contentFlags: string[] = [];
    const correspondenceFlags: boolean[] = [];
    for (const id of order) {
      const meta = transcriptDisplay.get(id);
      roles.push(meta?.role ?? null);
      durableTurnIds.push(meta?.turnId ?? null);
      hiddenPromptFlags.push(meta?.hiddenPrompt ?? false);
      startsTurnFlags.push(meta?.startsTurn ?? true);
      automationPromptFlags.push(meta?.hasAutomationPrompt ?? false);
      arrivalFlags.push(meta?.isArrival ?? false);
      contentFlags.push(meta?.hasAssistantText ? "x" : "");
      correspondenceFlags.push(meta?.isCorrespondence ?? false);
    }
    return {
      roles,
      durableTurnIds,
      hiddenPromptFlags,
      startsTurnFlags,
      automationPromptFlags,
      arrivalFlags,
      contentFlags,
      correspondenceFlags
    };
  }, [order, transcriptDisplay]);
  const visibleOrder = useMemo(
    () =>
      visibleMessageIds({
        ids: order,
        roles,
        hiddenPromptFlags,
        contents: contentFlags,
        correspondenceFlags
      }),
    [order, roles, hiddenPromptFlags, contentFlags, correspondenceFlags]
  );

  const hostingTurns = useTurnsHostingBlocks();
  const selectSegments = useMemo(() => createMessageSegmentsSelector(), []);
  const segments = useMemo(
    () =>
      selectSegments(
        {
          ids: order,
          roles,
          turnIds: durableTurnIds,
          hiddenPromptFlags,
          startsTurnFlags,
          automationPromptFlags,
          arrivalFlags,
          visibleIds: visibleOrder
        },
        {
          display: transcriptDisplay,
          activeTurnId: running ? currentTurnId : null,
          hosts: hostingTurns
        }
      ),
    [
      selectSegments,
      hostingTurns,
      transcriptDisplay,
      running,
      currentTurnId,
      order,
      roles,
      durableTurnIds,
      hiddenPromptFlags,
      startsTurnFlags,
      automationPromptFlags,
      arrivalFlags,
      visibleOrder
    ]
  );
  const displaySegments = useMemo(
    () =>
      segments.filter((segment) =>
        messageSegmentHasContent(segment, transcriptDisplay, hostingTurns)
      ),
    [segments, transcriptDisplay, hostingTurns]
  );
  return { visibleOrder, hostingTurns, segments, displaySegments };
}
