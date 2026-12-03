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
      className="relative -top-px flex flex-none items-center gap-1.5 h-[var(--control-size-sm)] max-w-45 px-2.5 py-0 rounded-pill bg-surface-soft shadow-[inset_0_0_0_var(--border-width)_var(--line)] text-ink-soft text-label whitespace-nowrap transition-[background,color] duration-[var(--motion-snap)] ease-[var(--smooth-out)] hover:bg-fill-hover hover:text-ink data-[active]:bg-fill-selected data-[active]:text-ink @max-[34em]/surface-head:data-[lead]:px-1.5"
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
