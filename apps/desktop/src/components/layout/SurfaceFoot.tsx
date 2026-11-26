import type { ReactNode } from "react";

const present = (node: ReactNode): boolean => node !== undefined && node !== null && node !== "";

export function SurfaceFoot({
  start,
  note,
  children
}: {
  start?: ReactNode;
  note?: string | undefined;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <footer className="layout-foot">
      {present(start) && <div className="layout-foot__start">{start}</div>}
      {present(note) && <span className="layout-foot__note">{note}</span>}
      {children}
    </footer>
  );
}
