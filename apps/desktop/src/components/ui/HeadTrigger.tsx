import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";

export function HeadTrigger({
  active = false,
  lead,
  children,
  ref,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "children" | "className" | "style"> & {
  active?: boolean | undefined;
  lead?: ReactNode;
  children: ReactNode;
  ref?: Ref<HTMLButtonElement>;
}): React.JSX.Element {
  return (
    <Button
      variant="bare"
      ref={ref}
      {...rest}
      data-active={active || undefined}
      data-lead={lead === undefined ? undefined : ""}
      className="relative flex flex-none items-center gap-1.5 h-[var(--control-size-sm)] max-w-45 px-2.5 py-0 rounded-[var(--r-stage-control)] bg-transparent text-ink-soft text-label font-medium whitespace-nowrap transition-[background,color,transform] duration-[var(--motion-snap)] ease-[var(--smooth-out)] hover:bg-[var(--state-hover-bg)] hover:text-ink data-[active]:bg-[var(--state-selected-bg)] data-[active]:text-ink active:scale-[var(--press-scale)] focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)] @max-[34em]/surface-head:data-[lead]:px-1.5"
    >
      {lead}
      {children}
    </Button>
  );
}

export function TriggerText({
  swapKey,
  children
}: {
  swapKey: string;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <BlurSwap swapKey={swapKey} className="min-w-0 max-w-full @max-[34em]/surface-head:hidden">
      {children}
    </BlurSwap>
  );
}
