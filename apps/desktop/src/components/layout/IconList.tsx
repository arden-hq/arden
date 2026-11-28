import type { ReactElement, ReactNode } from "react";

export function IconList({ children }: { children: ReactNode }): ReactElement {
  return <ul className="flex flex-col gap-3 my-0 px-0 list-none">{children}</ul>;
}

export function IconListItem({
  icon,
  children
}: {
  icon: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <li className="grid grid-cols-[16px_minmax(0,1fr)] gap-x-3 items-start text-ink-soft text-body leading-[var(--leading-body)] text-pretty">
      <span aria-hidden className="flex items-center h-[calc(1em*var(--leading-body))] text-muted">
        {icon}
      </span>
      <span>{children}</span>
    </li>
  );
}
