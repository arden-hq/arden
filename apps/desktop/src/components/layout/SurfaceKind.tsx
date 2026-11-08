import type { ReactNode } from "react";
import { SurfaceKindContext, type SurfaceKind } from "./surfaceKindContext";

export function SurfaceKindScope({ kind, children }: { kind: SurfaceKind; children: ReactNode }) {
  return <SurfaceKindContext value={kind}>{children}</SurfaceKindContext>;
}
