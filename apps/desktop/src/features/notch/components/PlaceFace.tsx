import { SpaceMark as StateMark } from "@/components/domain/SpaceMark";
import type { SpaceMarkState } from "@/components/domain/space-mark/causticRenderer";
import { SpaceMark } from "@/components/domain/space-mark/SpaceMark";
import { NotchFace } from "@/components/layout/NotchParts";
import type { NotchPlace } from "../lib/notchView";

/** A place's state as its mark shows it: the motion is the signal. */
export type PlaceState = Extract<SpaceMarkState, "idle" | "working" | "asking" | "blocked">;

/** A Space's mark is drawn this large so that it fills the tile's square to its corners. */
const SPACE_MARK = 120;
const CHAT_MARK = 32;

/**
 * A place's face, at tile size. A Space wears its own mark, in its own look; a chat on no
 * Space has none and wears the house state mark on a quiet fill.
 */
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

const CHAT_STATE = {
  idle: "idle",
  working: "working",
  asking: "waiting",
  blocked: "waiting"
} as const;
