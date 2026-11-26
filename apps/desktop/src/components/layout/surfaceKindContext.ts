import { createContext, use } from "react";

export const SURFACE_KIND = { page: "page", bar: "bar", peek: "peek", dialog: "dialog" } as const;
export type SurfaceKind = (typeof SURFACE_KIND)[keyof typeof SURFACE_KIND];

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
