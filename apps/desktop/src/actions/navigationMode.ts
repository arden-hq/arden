import { getState } from "@/stores";

const NAVIGATION_MODE = { person: "person", automatic: "automatic" } as const;
export type NavigationMode = (typeof NAVIGATION_MODE)[keyof typeof NAVIGATION_MODE];

export function navigationYields(intent: AbortSignal, mode: NavigationMode): boolean {
  return intent.aborted || (mode === NAVIGATION_MODE.automatic && getState().workspace !== null);
}
