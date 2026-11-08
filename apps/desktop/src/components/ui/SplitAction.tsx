import type { MouseEventHandler, ReactElement, ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { ChevronDown } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import "@/components/layout/split-action.css";

export function SplitAction({
  children,
  label,
  disabled,
  onAction,
  menu
}: {
  children: ReactNode;
  label: string;
  disabled: boolean;
  onAction: MouseEventHandler<HTMLButtonElement>;
  menu?:
    | { label: string; expanded: boolean; onOpen: MouseEventHandler<HTMLButtonElement> }
    | undefined;
}): ReactElement {
  return (
    <span className="split-action">
      <Button
        variant="primary"
        size="sm"
        autoFocus
        disabled={disabled}
        aria-label={label}
        onClick={onAction}
      >
        {children}
      </Button>
      {menu && (
        <Button
          variant="primary"
          size="sm"
          iconOnly
          iconTone="primary"
          aria-label={menu.label}
          aria-haspopup="menu"
          aria-expanded={menu.expanded}
          onClick={menu.onOpen}
        >
          <ChevronDown size={ICON.XS} aria-hidden />
        </Button>
      )}
    </span>
  );
}
