import type { MouseEvent, ReactNode } from "react";
import { ChevronDown } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { ICON } from "@/lib/theme/icons";

export function ValueTrigger({
  children,
  label,
  open,
  disabled = false,
  onOpen
}: {
  children: ReactNode;
  label: string;
  open: boolean;
  disabled?: boolean;
  onOpen: (event: MouseEvent<HTMLButtonElement>) => void;
}): React.JSX.Element {
  return (
    <Button
      size="sm"
      steady="compact"
      trailingIcon={<ChevronDown size={ICON.SM} className="text-muted" aria-hidden />}
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={open}
      active={open}
      disabled={disabled}
      className="justify-between [--button-gap:var(--space-1-5)]"
      onClick={onOpen}
    >
      {children}
    </Button>
  );
}
