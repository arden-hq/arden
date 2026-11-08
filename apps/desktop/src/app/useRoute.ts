import { useShallow } from "zustand/react/shallow";
import { selectRoute, type Route } from "@/lib/shell/route";
import { useStore } from "@/stores";

export function useRoute(): Route {
  return useStore(useShallow(selectRoute));
}
