import { SpaceMark as StateMark } from "@/components/domain/SpaceMark";
import type { SpaceMarkState } from "@/components/domain/space-mark/causticRenderer";
import { SpaceMark } from "@/components/domain/space-mark/SpaceMark";
import { NotchFace } from "@/components/layout/NotchParts";
import type { SpaceMarkState as StateMarkState } from "@/domain/space/spaceIcons";
import type { NotchPlace } from "../lib/notchView";

export type PlaceState = Extract<SpaceMarkState, "idle" | "working" | "asking" | "blocked">;

const SPACE_MARK = 120;
const CHAT_MARK = 32;

export function PlaceFace({
  place,
  state
}: {
  readonly place: Pick<NotchPlace, "spaceKey">;
  readonly state: PlaceState;
}): React.JSX.Element {
  if (place.spaceKey !== undefined)
    return (
      <NotchFace>
        <SpaceMark spaceKey={place.spaceKey} state={state} size={SPACE_MARK} />
      </NotchFace>
    );
  return (
    <NotchFace soft>
      <StateMark state={CHAT_STATE[state]} size={CHAT_MARK} />
    </NotchFace>
  );
}

const CHAT_STATE: Record<PlaceState, StateMarkState> = {
  idle: "idle",
  working: "working",
  asking: "waiting",
  blocked: "waiting"
};
