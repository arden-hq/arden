import { useMemo, useState, type ReactNode } from "react";
import { warmMarks, type SpaceMarkState } from "@/components/domain/space-mark/causticRenderer";
import { SpaceLooks, SpaceStates } from "@/components/domain/space-mark/spaceStates";
import { sameLook, spaceLooksOf } from "@/components/domain/space-mark/spaceLook";
import { SpaceItems, useSpaces } from "@/features/sessions";
import { useOnMount } from "@/lib/react/useOnMount";

export function SpaceStatesProvider({
  children
}: {
  readonly children: ReactNode;
}): React.JSX.Element {
  const spaces = useSpaces();
  useOnMount(warmMarks);
  const states = useSettledMap(
    useMemo(() => new Map(spaces.map((space) => [space.space.key, space.state])), [spaces]),
    sameState
  );
  const looks = useSettledMap(
    useMemo(() => spaceLooksOf(spaces.map((space) => space.space)), [spaces]),
    sameLook
  );
  return (
    <SpaceItems value={spaces}>
      <SpaceStates value={states}>
        <SpaceLooks value={looks}>{children}</SpaceLooks>
      </SpaceStates>
    </SpaceItems>
  );
}

const sameState = (a: SpaceMarkState, b: SpaceMarkState) => a === b;

function useSettledMap<V>(
  next: ReadonlyMap<string, V>,
  same: (a: V, b: V) => boolean
): ReadonlyMap<string, V> {
  const [kept, setKept] = useState(next);
  const equal =
    kept.size === next.size &&
    [...next].every(([key, value]) => {
      const old = kept.get(key);
      return old !== undefined && same(old, value);
    });
  const settled = equal ? kept : next;
  if (settled !== kept) setKept(settled);
  return settled;
}
