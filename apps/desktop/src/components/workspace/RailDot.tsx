import { StatusMark } from "@/components/ui/StatusMark";
import type { StatusTone } from "@/lib/theme/statusTone";
import { type RailLane } from "@/components/workspace/railLane";

export type RailStatus = "calm" | "working" | "unread" | "ask" | "blocked";

const RAIL_STATUS_TONE: Record<Exclude<RailStatus, "calm">, StatusTone> = {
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
      status === "calm" ? null : (
        <StatusMark kind="dot" tone={RAIL_STATUS_TONE[status]} live={status === "working"} />
      ),
    markData: { "data-state": status, "data-lane": "dot" }
  } as const;
}
