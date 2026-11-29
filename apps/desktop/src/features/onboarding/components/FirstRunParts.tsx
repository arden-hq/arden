import type { ReactNode } from "react";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import { useEventListener } from "@/lib/react/useEventListener";

export function PrimaryAction({
  onActivate,
  disabled = false,
  children
}: {
  readonly onActivate: () => void;
  readonly disabled?: boolean;
  readonly children: ReactNode;
}): React.JSX.Element {
  useEventListener(
    window,
    "keydown",
    (event) => {
      if (event.key !== "Enter" || event.defaultPrevented || event.repeat) return;
      if (event.target instanceof Element && event.target.closest("a, button, input, textarea"))
        return;
      event.preventDefault();
      onActivate();
    },
    { enabled: !disabled }
  );
  return (
    <Button variant="primary" disabled={disabled} onClick={onActivate}>
      {children}
    </Button>
  );
}

export function Swap({
  swapKey,
  className,
  children
}: {
  readonly swapKey: string;
  readonly className: string;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <BlurSwap swapKey={swapKey} variant="block" className={className}>
      {children}
    </BlurSwap>
  );
}
