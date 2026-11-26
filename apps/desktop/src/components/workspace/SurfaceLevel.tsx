import { SurfaceLevelContext } from "@/components/workspace/useSurfaceLevel";
import { type ReactNode } from "react";

export function SurfaceLevelProvider({
  level,
  children
}: {
  level: number;
  children: ReactNode;
}): React.JSX.Element {
  return <SurfaceLevelContext value={level}>{children}</SurfaceLevelContext>;
}
