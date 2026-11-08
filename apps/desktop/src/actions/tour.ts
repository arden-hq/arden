export type TourRequest = "getting_around" | "your_work" | "talking" | "you" | "all";

const TOUR_EVENT = "arden:tour";

export const isTourRequest = (value: unknown): value is TourRequest =>
  value === "getting_around" ||
  value === "your_work" ||
  value === "talking" ||
  value === "you" ||
  value === "all";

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
