import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import "@/components/layout/head-trigger.css";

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
      className="head-trigger"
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
    <BlurSwap swapKey={swapKey} className="head-trigger__text">
      {children}
    </BlurSwap>
  );
}
