import { Fragment, type ReactElement, type ReactNode } from "react";
import clsx from "clsx";

export function FieldRow({
  fields,
  ends
}: {
  fields: readonly [ReactNode] | readonly [ReactNode, ReactNode];
  ends: readonly [ReactNode] | readonly [ReactNode, ReactNode];
}): ReactElement {
  let cols = "grid-cols-[minmax(0,1fr)_auto]";
  if (fields.length === 1 && ends.length === 2) cols = "grid-cols-[minmax(0,1fr)_auto_auto]";
  else if (fields.length === 2 && ends.length === 1)
    cols = "grid-cols-[repeat(2,minmax(0,1fr))_auto]";
  return (
    <div
      className={clsx("grid items-center gap-2", cols)}
      data-fields={fields.length}
      data-ends={ends.length}
    >
      {[...fields, ...ends].map((node, index) => (
        <Fragment key={index}>{node}</Fragment>
      ))}
    </div>
  );
}
