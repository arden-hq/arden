import type { ReactNode, Ref } from "react";
import clsx from "clsx";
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
  const className = clsx(
    "grid col-span-full min-w-0 [&>.arden-button]:justify-self-start [&>.arden-button]:ms-[calc(-1*var(--hang-start)*var(--hang-ink))]",
    kind === "columns" ? "grid-cols-subgrid" : "grid-cols-[minmax(0,1fr)]"
  );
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
