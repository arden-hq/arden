import type { ReactNode } from "react";
import "./floating-card.css";

export function FloatingCard({
  onHover,
  children
}: {
  onHover?: (hovered: boolean) => void;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <section
      className="floating-card"
      onPointerEnter={onHover && (() => onHover(true))}
      onPointerLeave={onHover && (() => onHover(false))}
    >
      {children}
    </section>
  );
}
