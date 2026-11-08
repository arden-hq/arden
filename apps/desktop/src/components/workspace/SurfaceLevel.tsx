import { SurfaceLevelContext } from "@/components/workspace/useSurfaceLevel";
import { type ReactNode } from "react";

export function SurfaceLevelProvider({ level, children }: { level: number; children: ReactNode }) {
  return <SurfaceLevelContext value={level}>{children}</SurfaceLevelContext>;
}
