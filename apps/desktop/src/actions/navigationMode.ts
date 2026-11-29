import { getState } from "@/stores";

export type NavigationMode = "person" | "automatic";

export function navigationYields(intent: AbortSignal, mode: NavigationMode): boolean {
  return intent.aborted || (mode === "automatic" && getState().workspace !== null);
}
