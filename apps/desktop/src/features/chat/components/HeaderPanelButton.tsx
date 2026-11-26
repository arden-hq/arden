import { Button } from "@/components/ui/Button";
import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import clsx from "clsx";

export function HeaderPanelButton({
  active = false,
  className,
  children,
  ref,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "children"> & {
  active?: boolean | undefined;
  children: ReactNode;
  ref?: Ref<HTMLButtonElement>;
}): React.JSX.Element {
  return (
    <Button
      variant="bare"
      ref={ref}
      {...rest}
      data-active={active || undefined}
      className={clsx("board-chat__panel-button chat-pill", className)}
    >
      {children}
    </Button>
  );
}
