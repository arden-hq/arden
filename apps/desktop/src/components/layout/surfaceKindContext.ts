import { createContext, use } from "react";

export type SurfaceKind = "page" | "bar" | "peek" | "dialog";

export const SurfaceKindContext = createContext<SurfaceKind | undefined>(undefined);

export function useSurfaceKind(): SurfaceKind {
  const kind = use(SurfaceKindContext);
  if (kind === undefined) {
    throw new Error(
      "A surface head stands in a surface: its root states the kind (SurfaceKindScope)."
    );
  }
  return kind;
}
