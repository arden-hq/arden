import { StatusMark } from "@/components/ui/StatusMark";

export type RailStatus = "calm" | "working" | "unread" | "ask" | "blocked";

const TONE = {
  working: "accent",
  unread: "ink",
  ask: "warn",
  blocked: "warn"
} as const satisfies Record<Exclude<RailStatus, "calm">, string>;

export type RailDotResult = {
  readonly mark: React.JSX.Element | null;
  readonly markData: { readonly "data-state": RailStatus; readonly "data-lane": "dot" };
};

export function railDot(status: RailStatus): RailDotResult {
  return {
    mark:
      status === "calm" ? null : (
        <StatusMark kind="dot" tone={TONE[status]} live={status === "working"} />
      ),
    markData: { "data-state": status, "data-lane": "dot" }
  } as const;
}
