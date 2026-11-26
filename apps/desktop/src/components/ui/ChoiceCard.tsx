import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { type ChoiceKind } from "@/components/ui/ChoiceCardValues";

export function ChoiceCardGroup({
  label,
  children,
  ...rest
}: Omit<ComponentPropsWithoutRef<"div">, "role" | "aria-label"> & {
  label: string;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <div {...rest} role="radiogroup" aria-label={label}>
      {children}
    </div>
  );
}

export function ChoiceCard({
  kind,
  checked,
  children,
  ...rest
}: Omit<ComponentPropsWithoutRef<"button">, "role" | "type" | "aria-checked"> & {
  kind: ChoiceKind;
  checked: boolean;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <button {...rest} type="button" role={kind} aria-checked={checked}>
      {children}
    </button>
  );
}
