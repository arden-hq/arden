import type { ReactElement, ReactNode } from "react";
import { CORNER } from "./corners";
import "./multi-choice.css";

export function MultiChoiceGroup({
  label,
  children
}: {
  label: string;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="multi-choice" {...CORNER.control} role="group" aria-label={label}>
      {children}
    </div>
  );
}

export function MultiChoiceOption({
  label,
  pressed,
  onClick,
  children
}: {
  label: string;
  pressed: boolean;
  onClick: () => void;
  children: ReactNode;
}): ReactElement {
  return (
    <button
      type="button"
      className="multi-choice__option"
      {...CORNER.fill}
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
