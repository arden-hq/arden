import type { ReactElement, ReactNode, Ref } from "react";
import { NonModalDialog } from "@/components/ui/NonModalDialog";
import { CORNER } from "./corners";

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
      className="fixed top-13 right-3 z-[calc(var(--z-demo)+2)] w-[var(--surface-width-inspector)] max-w-[calc(100vw-24px)] max-h-[calc(100dvh-68px)] text-ink text-xs leading-[var(--leading-metadata)] [&_:focus-visible]:outline-none [&_:focus-visible]:shadow-[var(--focus-ring)] surface-peek scroll-frame"
      {...CORNER.shell}
      {...data}
      aria-label={label}
    >
      {children}
    </NonModalDialog>
  );
}
