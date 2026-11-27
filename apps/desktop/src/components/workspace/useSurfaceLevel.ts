import { createContext, createElement, use, type ReactNode } from "react";

const SURFACE_LEVEL_MAX = 8;

const SURFACE_LIFT = 2;

const SurfaceLevelContext = createContext<number>(1);

export function SurfaceLevelProvider({
  level,
  children
}: {
  level: number;
  children: ReactNode;
}): React.JSX.Element {
  return createElement(SurfaceLevelContext, { value: level }, children);
}

export function useSurfaceLevel(): number {
  return use(SurfaceLevelContext);
}

export function liftedLevel(level: number, by: number = SURFACE_LIFT): number {
  return Math.min(SURFACE_LEVEL_MAX, level + by);
}
