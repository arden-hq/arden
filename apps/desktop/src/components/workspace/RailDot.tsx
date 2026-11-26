import { StatusMark } from "@/components/ui/StatusMark";
import type { StatusTone } from "@/lib/theme/statusTone";
import { RAIL_LANE, type RailLane } from "@/components/workspace/railLane";

const RAIL_STATUS = {
  calm: "calm",
  working: "working",
  unread: "unread",
  ask: "ask",
  blocked: "blocked"
} as const;
export type RailStatus = (typeof RAIL_STATUS)[keyof typeof RAIL_STATUS];

const RAIL_STATUS_TONE: Record<Exclude<RailStatus, typeof RAIL_STATUS.calm>, StatusTone> = {
  working: "accent",
  unread: "ink",
  ask: "warn",
  blocked: "warn"
};

export type RailDotResult = {
  readonly mark: React.JSX.Element | null;
  readonly markData: { readonly "data-state": RailStatus; readonly "data-lane": RailLane };
};

export function railDot(status: RailStatus): RailDotResult {
  return {
    mark:
      status === RAIL_STATUS.calm ? null : (
        <StatusMark
          kind="dot"
          tone={RAIL_STATUS_TONE[status]}
          live={status === RAIL_STATUS.working}
        />
      ),
    markData: { "data-state": status, "data-lane": RAIL_LANE.dot }
  } as const;
}
