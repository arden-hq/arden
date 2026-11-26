import { Fragment, type ReactElement, type ReactNode } from "react";
import "./field-row.css";

export function FieldRow({
  fields,
  ends
}: {
  fields: readonly [ReactNode] | readonly [ReactNode, ReactNode];
  ends: readonly [ReactNode] | readonly [ReactNode, ReactNode];
}): ReactElement {
  return (
    <div className="field-row" data-fields={fields.length} data-ends={ends.length}>
      {[...fields, ...ends].map((node, index) => (
        <Fragment key={index}>{node}</Fragment>
      ))}
    </div>
  );
}
