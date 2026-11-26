import { CancelCircle, Check } from "@/components/icons";
import type { WorkState } from "@/domain/work/workState";
import { SpaceMark } from "@/components/domain/SpaceMark";
import { ICON } from "@/lib/theme/icons";

export function TaskStateGlyph({
  state
}: {
  readonly state?: WorkState | undefined;
}): React.JSX.Element {
  if (state === "done") return <Check size={ICON.SM} />;
  if (state === "cancelled" || state === "stopped") return <CancelCircle size={ICON.SM} />;
  return <SpaceMark state={state === "working" ? "working" : "idle"} size={ICON.SM} />;
}
