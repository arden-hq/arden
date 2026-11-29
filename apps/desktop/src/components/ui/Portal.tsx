import type { ReactNode } from "react";
import { createPortal } from "react-dom";

function targetElement(into: Element | PortalTarget): Element | null {
  if (typeof into !== "string") return into;
  return into === "app" ? document.querySelector("#app") : document.body;
}

export function Portal({
  into = "body",
  children
}: {
  into?: Element | PortalTarget;
  children: ReactNode;
}): React.JSX.Element | null {
  const element = targetElement(into);
  return element ? createPortal(children, element) : null;
}

export type PortalTarget = "app" | "body";
