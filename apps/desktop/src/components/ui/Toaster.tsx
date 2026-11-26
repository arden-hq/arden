import { createPortal } from "react-dom";
import { Toaster as SonnerToaster, useSonner } from "sonner";
/* Sonner gates only its visual chrome behind `[data-styled='true']`, which
   `unstyled` turns off. Positioning, stacking and the swipe transforms live in
   this sheet ungated, so it stays even though the card is entirely Arden's. */
import "sonner/dist/styles.css";
import { useOverlayFootprint, type OverlayRect } from "@/lib/dom/overlayFootprint";
import { TOAST_LIFETIME_MS, TOAST_VISIBLE } from "@/lib/toast/taskToast";

function toastsRect(): OverlayRect | undefined {
  let found: OverlayRect | undefined;
  for (const card of document.querySelectorAll("[data-sonner-toast]")) {
    const { left, top, right, bottom } = card.getBoundingClientRect();
    if (right <= left || bottom <= top) continue;
    found = found
      ? {
          left: Math.min(found.left, left),
          top: Math.min(found.top, top),
          right: Math.max(found.right, right),
          bottom: Math.max(found.bottom, bottom)
        }
      : { left, top, right, bottom };
  }
  return found;
}

export function Toaster(): React.ReactPortal | null {
  const { toasts } = useSonner();
  useOverlayFootprint(toastsRect, toasts.length > 0);
  if (typeof document === "undefined") return null;
  return createPortal(
    <SonnerToaster
      position="bottom-right"
      visibleToasts={TOAST_VISIBLE}
      duration={TOAST_LIFETIME_MS}
      gap={10}
      offset={16}
      mobileOffset={16}
      toastOptions={{ unstyled: true }}
    />,
    document.body
  );
}
