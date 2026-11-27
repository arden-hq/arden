import type { JSX, ReactNode } from "react";
import { CardHead } from "@/components/ui/CardParts";
import "@/components/layout/card-layout.css";

export function ApprovalHeading({
  source,
  children
}: {
  source: ReactNode;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className="approval-heading">
      <div className="approval-heading__meta">
        <CardHead source={source} />
      </div>
      {children}
    </div>
  );
}

export function ApprovalFrame({
  head,
  children
}: {
  head: ReactNode;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className="approval-frame">
      {head}
      {children}
    </div>
  );
}

export function ApprovalSections({
  kind,
  children
}: {
  kind: "details" | "calendar" | "automation" | "secret";
  children: ReactNode;
}): JSX.Element {
  return (
    <div className="approval-sections" data-kind={kind}>
      {children}
    </div>
  );
}

export function ApprovalFacts({ children }: { children: ReactNode }): JSX.Element {
  return (
    <div className="layout-approval-facts [font:var(--type-chat-detail)] [&>.fact-list]:[font:inherit]">
      {children}
    </div>
  );
}
