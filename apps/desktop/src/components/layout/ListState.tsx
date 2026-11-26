import type { ReactElement, ReactNode } from "react";
import { SkeletonGroup } from "@/components/ui/Skeleton";
import "./list-state.css";

export function ListState({ children }: { children: ReactNode }): ReactElement {
  return <div className="list-state">{children}</div>;
}

export function ListLoading({
  children,
  label
}: {
  children: ReactNode;
  label: string;
}): ReactElement {
  return (
    <SkeletonGroup className="list-loading" label={label}>
      {children}
    </SkeletonGroup>
  );
}
