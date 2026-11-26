import { NotchHome, NotchRow, NotchRows } from "@/components/layout/NotchParts";
import type { NotchPlace } from "../lib/notchView";
import { PlaceFace } from "./PlaceFace";

/** Nothing runs: every place by its mark and its name. One press on a row opens its whole chat. */
export function PlaceList({
  places,
  onOpen
}: {
  readonly places: readonly NotchPlace[];
  readonly onOpen: (place: NotchPlace) => void;
}): React.JSX.Element {
  return (
    <NotchRows label="Spaces">
      {places.map((place) => (
        <NotchRow
          key={place.key}
          name={place.name}
          disabled={place.sessionId === undefined}
          mark={
            <NotchHome place={place.key} size="row">
              <PlaceFace place={place} state={place.working ? "working" : "idle"} />
            </NotchHome>
          }
          onOpen={() => onOpen(place)}
        />
      ))}
    </NotchRows>
  );
}
