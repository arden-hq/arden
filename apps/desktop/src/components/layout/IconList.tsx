import type { ReactElement, ReactNode } from "react";
import "./icon-list.css";

export function IconList({ children }: { children: ReactNode }): ReactElement {
  return <ul className="icon-list">{children}</ul>;
}

export function IconListItem({
  icon,
  children
}: {
  icon: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <li>
      <span aria-hidden>{icon}</span>
      <span>{children}</span>
    </li>
  );
}
