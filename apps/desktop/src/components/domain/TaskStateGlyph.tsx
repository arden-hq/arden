import { CancelCircle, Check } from "@/components/icons";
import { type WorkState, WORK_STATE } from "@/domain/work/workState";
import { SpaceMark } from "@/components/domain/SpaceMark";
import { ICON } from "@/lib/theme/icons";

export function TaskStateGlyph({
  state
}: {
  readonly state?: WorkState | undefined;
}): React.JSX.Element {
  if (state === WORK_STATE.done) return <Check size={ICON.SM} />;
  if (state === WORK_STATE.cancelled || state === WORK_STATE.stopped)
    return <CancelCircle size={ICON.SM} />;
  return <SpaceMark state={state === WORK_STATE.working ? "working" : "idle"} size={ICON.SM} />;
}
