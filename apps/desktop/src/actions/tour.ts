import { isTourGroup, TOUR_GROUP, type TourGroup } from "@arden-hq/protocol/tools";

export const TOUR_REQUEST = TOUR_GROUP;
export type TourRequest = TourGroup;

const TOUR_EVENT = "arden:tour";

export const isTourRequest = isTourGroup;

export function startTour(request: TourRequest): void {
  window.dispatchEvent(new CustomEvent<TourRequest>(TOUR_EVENT, { detail: request }));
}

export function onTourRequest(listener: (request: TourRequest) => void): () => void {
  const handle = (event: Event) => {
    const request: unknown = event instanceof CustomEvent ? event.detail : undefined;
    if (isTourRequest(request)) listener(request);
  };
  window.addEventListener(TOUR_EVENT, handle);
  return () => window.removeEventListener(TOUR_EVENT, handle);
}
