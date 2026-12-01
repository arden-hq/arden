import { CancelCircle, Check, Clock, DashedCircle, PauseCircle } from "@/components/icons";
import { type WorkState } from "@/domain/work/workState";
import { MotionMark } from "@/components/ui/MotionMark";
import { StatusMark } from "@/components/ui/StatusMark";
import { ICON } from "@/lib/theme/icons";

export function TaskStateGlyph({
  state,
  danger = false
}: {
  readonly state?: WorkState | undefined;
  readonly danger?: boolean;
}): React.JSX.Element {
  switch (state) {
    case "working":
      return <MotionMark motion="relay" size={ICON.SM} className="text-accent" />;
    case "needs_you":
      return <StatusMark kind="dot" tone="warn" />;
    case "waiting":
    case "deferred":
      return <Clock size={ICON.SM} className="text-muted" aria-hidden />;
    case "on_hold":
      return <PauseCircle size={ICON.SM} className="text-muted" aria-hidden />;
    case "done":
      return <Check size={ICON.SM} className="text-ok" aria-hidden />;
    case "stopped":
      return (
        <CancelCircle size={ICON.SM} className={danger ? "text-bad" : "text-muted"} aria-hidden />
      );
    case "cancelled":
      return <CancelCircle size={ICON.SM} className="text-muted" aria-hidden />;
    case "open":
    case undefined:
      return <DashedCircle size={ICON.SM} className="text-muted" aria-hidden />;
  }
}
