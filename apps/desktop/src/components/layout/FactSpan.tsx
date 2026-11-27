import "./fact-span.css";
import type { ReactNode, Ref } from "react";
import { Reveal } from "@/components/ui/Reveal";

export function FactSpan({
  kind = "block",
  reveal = false,
  ref,
  children
}: {
  kind?: FactSpanKind;
  reveal?: boolean;
  ref?: Ref<HTMLDivElement> | undefined;
  children: ReactNode;
}): React.JSX.Element {
  const className =
    kind === "columns" ? "layout-fact-span layout-fact-span--columns" : "layout-fact-span";
  return reveal ? (
    <Reveal ref={ref} className={className}>
      {children}
    </Reveal>
  ) : (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}

type FactSpanKind = "block" | "columns";
