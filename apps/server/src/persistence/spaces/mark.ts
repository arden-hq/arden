import {
  MARK_COLOUR_CHOICE,
  SPACE_MARK,
  SPACE_MARK_COLOUR,
  SPACE_MARK_MEDIUM,
  type SpaceMark,
  type SpaceMarkColour,
  type SpaceMarkMedium
} from "@arden-hq/protocol/spaces"
import { Schema } from "effect"

export interface StoredMarkLook {
  readonly colour: SpaceMarkColour | null
  readonly medium: SpaceMarkMedium
  readonly zoom: number
  readonly aberration: number
  readonly focus: number
}

const unit = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }))

export const StoredMarkLookSchema = Schema.Struct({
  colour: Schema.NullOr(Schema.Literals(Object.values(SPACE_MARK_COLOUR))),
  medium: Schema.Literals(Object.values(SPACE_MARK_MEDIUM)),
  zoom: unit,
  aberration: unit,
  focus: unit
})

export const publicMark = (stored: StoredMarkLook | null): SpaceMark =>
  stored === null
    ? { kind: SPACE_MARK.automatic }
    : {
        kind: SPACE_MARK.set,
        look: {
          colour:
            stored.colour === null
              ? { kind: MARK_COLOUR_CHOICE.automatic }
              : { kind: MARK_COLOUR_CHOICE.chosen, colour: stored.colour },
          medium: stored.medium,
          zoom: stored.zoom,
          aberration: stored.aberration,
          focus: stored.focus
        }
      }

export const storedMark = (mark: SpaceMark): StoredMarkLook | null => {
  switch (mark.kind) {
    case SPACE_MARK.automatic:
      return null
    case SPACE_MARK.set:
      return {
        colour:
          mark.look.colour.kind === MARK_COLOUR_CHOICE.chosen ? mark.look.colour.colour : null,
        medium: mark.look.medium,
        zoom: mark.look.zoom,
        aberration: mark.look.aberration,
        focus: mark.look.focus
      }
  }
}
