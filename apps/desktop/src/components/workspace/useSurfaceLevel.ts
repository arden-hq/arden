import { createContext, use } from "react";

const SURFACE_LEVEL_MAX = 8;

const SURFACE_LIFT = 2;

export const SurfaceLevelContext = createContext<number>(1);

export function useSurfaceLevel(): number {
  return use(SurfaceLevelContext);
}

export function liftedLevel(level: number, by: number = SURFACE_LIFT): number {
  return Math.min(SURFACE_LEVEL_MAX, level + by);
}
