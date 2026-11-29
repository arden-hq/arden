import { SpaceStateMark } from "./SpaceName";
import type { MenuAction } from "@/lib/menu/model";

export function spaceChoices(
  spaces: ReadonlyArray<{ readonly key: string; readonly name: string }>,
  current: string | null | undefined,
  pick: (key: string) => void
): MenuAction[] {
  return spaces.map((space) => ({
    id: space.key,
    label: space.name,
    mark: <SpaceStateMark spaceKey={space.key} />,
    checked: space.key === current,
    run: () => pick(space.key)
  }));
}
