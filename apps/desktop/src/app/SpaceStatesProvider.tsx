import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { SpaceMarkLook } from "@arden-hq/protocol/spaces";
import { warmMarks, type SpaceMarkState } from "@/components/domain/space-mark/causticRenderer";
import { SpaceLooks, SpaceStates } from "@/components/domain/space-mark/spaceStates";
import { sameLook } from "@/components/domain/space-mark/spaceLook";
import { useSpaces } from "@/features/sessions";

export function SpaceStatesProvider({ children }: { readonly children: ReactNode }) {
  const spaces = useSpaces();
  useEffect(warmMarks, []);
  const states = useSettledMap(
    useMemo(() => new Map(spaces.map((space) => [space.space.key, space.state])), [spaces]),
    sameState
  );
  const looks = useSettledMap(
    useMemo(
      () =>
        new Map(
          spaces.flatMap((space): [string, SpaceMarkLook][] =>
            space.space.mark === null ? [] : [[space.space.key, space.space.mark]]
          )
        ),
      [spaces]
    ),
    sameLook
  );
  return (
    <SpaceStates value={states}>
      <SpaceLooks value={looks}>{children}</SpaceLooks>
    </SpaceStates>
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
