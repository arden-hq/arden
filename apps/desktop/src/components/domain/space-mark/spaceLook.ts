import {
  MARK_COLOUR_CHOICE,
  SPACE_MARK,
  type SpaceKind,
  type SpaceMark,
  type SpaceMarkColour,
  type SpaceMarkColourChoice,
  type SpaceMarkLook,
  type SpaceMarkMedium
} from "@arden-hq/protocol/spaces";
import { SPACE_KIND } from "@/lib/protocolValues/spaces";

export const DEFAULT_LOOK: SpaceMarkLook = {
  colour: { kind: MARK_COLOUR_CHOICE.automatic },
  medium: "pool",
  zoom: 0.42,
  aberration: 0.27,
  focus: 0.42
};

const MAIN_LOOK: SpaceMarkLook = {
  ...DEFAULT_LOOK,
  colour: { kind: MARK_COLOUR_CHOICE.chosen, colour: "mono" }
};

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

export function chosenColour(look: SpaceMarkLook): SpaceMarkColour | null {
  return look.colour.kind === MARK_COLOUR_CHOICE.chosen ? look.colour.colour : null;
}

function sameColour(a: SpaceMarkColourChoice, b: SpaceMarkColourChoice): boolean {
  if (a.kind === MARK_COLOUR_CHOICE.automatic) return b.kind === MARK_COLOUR_CHOICE.automatic;
  return b.kind === MARK_COLOUR_CHOICE.chosen && a.colour === b.colour;
}

export function sameLook(a: SpaceMarkLook, b: SpaceMarkLook): boolean {
  return (
    sameColour(a.colour, b.colour) &&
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
    readonly mark: SpaceMark;
  }>
): ReadonlyMap<string, SpaceMarkLook> {
  return new Map(
    spaces.map((space): [string, SpaceMarkLook] => [
      space.key,
      space.mark.kind === SPACE_MARK.set ? space.mark.look : defaultLook(space.kind)
    ])
  );
}
