import { StatusMark } from "@/components/ui/StatusMark";
import type { StatusTone } from "@/lib/theme/statusTone";

type RailLane = "dot" | "glyph";

export type RailStatus = "calm" | "working" | "unread" | "ask" | "blocked";

export interface RailDotOptions {
  readonly hollow?: boolean | undefined;
  readonly ringed?: boolean | undefined;
}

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

export function railDot(status: RailStatus, options: RailDotOptions = {}): RailDotResult {
  const markData = { "data-state": status, "data-lane": "dot" } as const;
  if (status === "calm") return { mark: null, markData };
  const tone = status === "unread" && options.hollow ? "neutral" : RAIL_STATUS_TONE[status];
  return {
    mark: (
      <StatusMark
        kind="dot"
        tone={tone}
        hollow={options.hollow === true}
        ringed={options.ringed === true}
        live={status === "working"}
      />
    ),
    markData
  };
}
