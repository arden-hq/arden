import type { ReactElement, ReactNode, Ref } from "react";
import { NonModalDialog } from "@/components/ui/NonModalDialog";
import { CORNER } from "./corners";
import "./tool-panel.css";

export function ToolPanel({
  ref,
  hidden,
  label,
  data,
  children
}: {
  ref: Ref<HTMLElement>;
  hidden: boolean;
  label: string;
  data: Readonly<Record<`data-${string}`, string>>;
  children: ReactNode;
}): ReactElement {
  return (
    <NonModalDialog
      ref={ref}
      hidden={hidden}
      className="tool-panel surface-peek scroll-frame"
      {...CORNER.shell}
      {...data}
      aria-label={label}
    >
      {children}
    </NonModalDialog>
  );
}
