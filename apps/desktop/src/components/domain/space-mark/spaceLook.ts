import type { SpaceKind, SpaceMarkLook, SpaceMarkMedium } from "@arden-hq/protocol/spaces";
import { SPACE_KIND } from "@/lib/protocolValues/spaces";

export const DEFAULT_LOOK: SpaceMarkLook = {
  colour: null,
  medium: "pool",
  zoom: 0.42,
  aberration: 0.27,
  focus: 0.42
};

const MAIN_LOOK: SpaceMarkLook = { ...DEFAULT_LOOK, colour: "mono" };

export function defaultLook(kind: SpaceKind): SpaceMarkLook {
  return kind === SPACE_KIND.main ? MAIN_LOOK : DEFAULT_LOOK;
}

export const MEDIUM_SLOT: Record<SpaceMarkMedium, number> = { pool: 0, swell: 1 };

export interface LensTerms {
  readonly zoom: number;
  readonly split: number;
  readonly sharp: number;
}

const splitOf = (aberration: number) => 0.15 + 8 * aberration ** 1.6;

export function lensTerms(look: SpaceMarkLook): LensTerms {
  return {
    zoom: 3.4 ** (look.zoom - DEFAULT_LOOK.zoom),
    split: splitOf(look.aberration) / splitOf(DEFAULT_LOOK.aberration),
    sharp: 8 + 12 * (look.focus - DEFAULT_LOOK.focus)
  };
}

export function sameLook(a: SpaceMarkLook, b: SpaceMarkLook): boolean {
  return (
    a.colour === b.colour &&
    a.medium === b.medium &&
    a.zoom === b.zoom &&
    a.aberration === b.aberration &&
    a.focus === b.focus
  );
}

export function spaceLooksOf(
  spaces: ReadonlyArray<{
    readonly key: string;
    readonly kind: SpaceKind;
    readonly mark: SpaceMarkLook | null;
  }>
): ReadonlyMap<string, SpaceMarkLook> {
  return new Map(
    spaces.map((space): [string, SpaceMarkLook] => [
      space.key,
      space.mark ?? defaultLook(space.kind)
    ])
  );
}
