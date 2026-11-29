import type { MouseEvent, ReactNode } from "react";
import { ChevronDown } from "@/components/icons";
import { Button } from "@/components/ui/Button";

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
      size="2xs"
      trailingIcon={ChevronDown}
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={open}
      active={open}
      disabled={disabled}
      onClick={onOpen}
    >
      {children}
    </Button>
  );
}
