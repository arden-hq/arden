import type { ComponentProps, ReactNode, Ref } from "react";
import { CheckboxRow } from "./CheckboxRows";
import "./content-layout.css";
import "./task-note.css";

const DESCRIPTION = "description";

export function TaskNoteBody({
  kind,
  children
}: {
  readonly kind: typeof DESCRIPTION | "update";
  readonly children: ReactNode;
}): React.JSX.Element {
  const described = kind === DESCRIPTION;
  const Element = described ? "section" : "div";
  return (
    <Element
      className="task-peek__note"
      data-content-layout={described ? "task-description" : undefined}
    >
      {children}
    </Element>
  );
}

export function TaskSteps({
  ref,
  heading,
  tally,
  children
}: {
  readonly ref: Ref<HTMLDivElement>;
  readonly heading: string;
  readonly tally: ReactNode;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <div className="task-peek__steps" ref={ref}>
      <h4>
        {heading} <small>{tally}</small>
      </h4>
      <ul>{children}</ul>
    </div>
  );
}

export function TaskStep({
  checkbox,
  children
}: {
  readonly checkbox: ComponentProps<typeof CheckboxRow>["checkbox"];
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <li data-done={checkbox.props.checked ? "true" : undefined}>
      <CheckboxRow
        checkbox={checkbox}
        label={<div className="task-peek__step-text">{children}</div>}
      />
    </li>
  );
}
