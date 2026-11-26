export const TOUR_REQUEST = {
  gettingAround: "getting_around",
  yourWork: "your_work",
  talking: "talking",
  you: "you",
  all: "all"
} as const;
export type TourRequest = (typeof TOUR_REQUEST)[keyof typeof TOUR_REQUEST];

const TOUR_EVENT = "arden:tour";

const TOUR_REQUESTS: ReadonlySet<unknown> = new Set(Object.values(TOUR_REQUEST));

export const isTourRequest = (value: unknown): value is TourRequest => TOUR_REQUESTS.has(value);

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
