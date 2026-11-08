import { useSyncExternalStore } from "react";

const noSubscription = () => () => {};

export function useClientRender(): boolean {
  return useSyncExternalStore(
    noSubscription,
    () => true,
    () => false
  );
}
