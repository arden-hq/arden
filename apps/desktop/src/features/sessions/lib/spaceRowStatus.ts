import { SPACE_MARK_STATE } from "@/components/domain/space-mark/causticRenderer";
import type { RailStatus } from "@/components/workspace/RailDot";
import type { SpaceItem } from "@/features/sessions/lib/useSpaces";

export interface SpaceRowStatus {
  readonly dot: Exclude<RailStatus, "calm" | "working"> | undefined;
  readonly hollow: boolean;
  readonly detailTone: "live" | "need" | "unread" | "quiet" | undefined;
  readonly attention: "ask" | "blocked" | undefined;
  readonly unreadHighlight: boolean;
}

export function spaceRowStatus(
  item: Pick<SpaceItem, "ask" | "state" | "active" | "unread">
): SpaceRowStatus {
  const { ask, state, active, unread } = item;
  if (state === SPACE_MARK_STATE.blocked) {
    return {
      dot: "blocked",
      hollow: false,
      detailTone: "need",
      attention: "blocked",
      unreadHighlight: false
    };
  }
  if (state === SPACE_MARK_STATE.working) {
    return {
      dot: unread ? "unread" : undefined,
      hollow: unread && active,
      detailTone: "live",
      attention: undefined,
      unreadHighlight: unread && !active
    };
  }
  if (ask !== undefined || state === SPACE_MARK_STATE.asking) {
    return {
      dot: "ask",
      hollow: false,
      detailTone: "need",
      attention: "ask",
      unreadHighlight: unread
    };
  }
  if (unread && active) {
    return {
      dot: "unread",
      hollow: true,
      detailTone: undefined,
      attention: undefined,
      unreadHighlight: false
    };
  }
  if (unread) {
    return {
      dot: "unread",
      hollow: false,
      detailTone: "unread",
      attention: undefined,
      unreadHighlight: true
    };
  }
  return {
    dot: undefined,
    hollow: false,
    detailTone: active ? undefined : "quiet",
    attention: undefined,
    unreadHighlight: false
  };
}
