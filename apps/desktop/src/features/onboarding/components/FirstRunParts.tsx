import { useEffect, useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { BlurSwap } from "@/components/ui/BlurSwap";

export function PrimaryAction({
  onActivate,
  disabled = false,
  children
}: {
  readonly onActivate: () => void;
  readonly disabled?: boolean;
  readonly children: ReactNode;
}) {
  const activate = useRef(onActivate);
  useEffect(() => {
    activate.current = onActivate;
  });
  useEffect(() => {
    if (disabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || event.defaultPrevented || event.repeat) return;
      if (event.target instanceof Element && event.target.closest("a, button, input, textarea"))
        return;
      event.preventDefault();
      activate.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [disabled]);
  return (
    <Button variant="primary" disabled={disabled} onClick={() => activate.current()}>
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
}) {
  return (
    <BlurSwap swapKey={swapKey} variant="block" className={className}>
      {children}
    </BlurSwap>
  );
}
