import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { PORTAL_TARGET, type PortalTarget } from "@/components/ui/PortalValues";

function targetElement(into: Element | PortalTarget): Element | null {
  if (typeof into !== "string") return into;
  return into === PORTAL_TARGET.app ? document.querySelector("#app") : document.body;
}

export function Portal({
  into = PORTAL_TARGET.body,
  children
}: {
  into?: Element | PortalTarget;
  children: ReactNode;
}): React.JSX.Element | null {
  const element = targetElement(into);
  return element ? createPortal(children, element) : null;
}
