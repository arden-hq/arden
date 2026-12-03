import type { ReactNode } from "react";

export function FloatingCard({
  onHover,
  children
}: {
  onHover?: (hovered: boolean) => void;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <section
      className="w-full rounded-menu bg-[var(--floating)] shadow-window text-ink [-webkit-app-region:no-drag]"
      onPointerEnter={onHover && (() => onHover(true))}
      onPointerLeave={onHover && (() => onHover(false))}
    >
      {children}
    </section>
  );
}
