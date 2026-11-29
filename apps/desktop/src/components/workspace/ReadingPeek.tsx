import { createPortal } from "react-dom";
import { SurfaceBody, SurfaceHead, SurfaceNav } from "@/components/layout/Layout";
import { SurfaceFoot } from "@/components/layout/SurfaceFoot";
import type { ReactNode } from "react";
import { PeekSurface } from "@/components/workspace/PeekSurface";

export function ReadingPeek({
  open,
  onClose,
  onExited,
  layer,
  title,
  meta,
  ariaLabel,
  closeLabel = "Close",
  footer,
  bar,
  actions,
  children
}: {
  open: boolean;
  onClose: () => void;
  onExited?: () => void;
  layer: string;
  title: string;
  meta?: ReactNode;
  ariaLabel?: string;
  closeLabel?: string;
  footer?: ReactNode;
  actions?: ReactNode;
  bar?: ReactNode;
  children: ReactNode;
}): React.ReactPortal | null {
  const root =
    typeof document === "undefined" ? null : (document.querySelector("#app") ?? document.body);
  if (!root) return null;
  return createPortal(
    <PeekSurface
      open={open}
      onClose={onClose}
      onExited={onExited}
      focusOnOpen
      focusSelector='[data-body="reading"]'
      closeOnOutsidePointerDown
      ariaLabel={ariaLabel ?? title}
      layer={layer}
      className="fixed top-14 right-[var(--floating-edge,1rem)] w-[min(40rem,calc(100vw-2rem))] max-h-[calc(100vh-4.625rem)] rounded-panel"
    >
      <SurfaceHead
        title={title}
        titleText={title}
        meta={meta}
        actions={actions}
        onClose={onClose}
        closeLabel={closeLabel}
      />
      {bar != null && <SurfaceNav>{bar}</SurfaceNav>}
      <SurfaceBody kind="reading">{children}</SurfaceBody>
      {footer && <SurfaceFoot>{footer}</SurfaceFoot>}
    </PeekSurface>,
    root
  );
}
