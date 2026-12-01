import type { ComponentProps, ReactNode, Ref } from "react";
import { Button } from "@/components/ui/Button";
import { CheckboxRow } from "./CheckboxRows";
import "./content-layout.css";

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
      className="text-ink-soft [&_p]:text-ink-soft [&_.typeset-compact>*+*]:mt-2 [&_.typeset-compact_:is(h1,h2,h3,h4)]:block [&_.typeset-compact_:is(h1,h2,h3,h4)]:mt-3 [&_.typeset-compact_:is(h1,h2,h3,h4)]:mb-1 [&_.typeset-compact_:is(h1,h2,h3,h4)]:text-muted [&_.typeset-compact_:is(h1,h2,h3,h4)]:text-metadata [&_.typeset-compact_:is(h1,h2,h3,h4)]:font-medium [&_.typeset-compact_:is(h1,h2,h3,h4)]:leading-[var(--leading-metadata)] [&_.typeset-compact_p>strong:only-child]:block [&_.typeset-compact_p>strong:only-child]:mt-3 [&_.typeset-compact_p>strong:only-child]:mb-1 [&_.typeset-compact_p>strong:only-child]:text-muted [&_.typeset-compact_p>strong:only-child]:text-metadata [&_.typeset-compact_p>strong:only-child]:font-medium [&_.typeset-compact_p>strong:only-child]:leading-[var(--leading-metadata)] [&_.typeset-compact_p:has(>strong:only-child)]:my-0 [&_.typeset-compact>:first-child]:mt-0 [&_.typeset-compact_:is(ul,ol)]:my-0 [&_.typeset-compact_:is(ul,ol)]:pl-3.5 [&_.typeset-compact_:is(ul,ol)]:grid [&_.typeset-compact_:is(ul,ol)]:gap-1 [&_.typeset-compact_li]:text-label [&_.typeset-compact_li]:leading-[var(--leading-reading)] [&_.typeset-compact_li]:text-ink-soft [&_.typeset-compact_li::marker]:text-muted [&_.typeset-compact_li::marker]:text-metadata"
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
  more,
  children
}: {
  readonly ref?: Ref<HTMLDivElement>;
  readonly heading?: string;
  readonly tally?: ReactNode;
  readonly more?:
    | {
        readonly hidden: number;
        readonly onShow: () => void;
      }
    | undefined;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <div ref={ref}>
      {heading !== undefined && (
        <h4 className="mt-0 mb-1.5 text-muted text-metadata font-medium leading-[var(--leading-metadata)]">
          {heading} {tally && <small className="font-normal">{tally}</small>}
        </h4>
      )}
      <ul className="list-none p-0 my-0 grid gap-0.5">
        {children}
        {more !== undefined && more.hidden > 0 && (
          <li className="pt-0.5 ps-[calc(var(--space-2)+var(--row-lead-mark)+var(--row-gap-regular))]">
            <Button textRole="inline" onClick={more.onShow}>
              Show {more.hidden} more
            </Button>
          </li>
        )}
      </ul>
    </div>
  );
}

export function TaskStep({
  checkbox,
  end,
  children
}: {
  readonly checkbox: ComponentProps<typeof CheckboxRow>["checkbox"];
  readonly end?: ReactNode;
  readonly children: ReactNode;
}): React.JSX.Element {
  const done = Boolean(checkbox.props.checked);
  return (
    <li
      data-done={done ? "true" : undefined}
      className={
        done
          ? "text-label leading-[var(--leading-reading)] font-normal text-muted"
          : "text-label leading-[var(--leading-reading)] font-medium text-ink"
      }
    >
      <CheckboxRow
        checkbox={checkbox}
        density="compact"
        muted={done}
        end={end}
        label={
          <div className="min-w-0 inline my-0 type-[inherit] [color:inherit] [&_.typeset-compact]:inline [&_.typeset-compact]:my-0 [&_.typeset-compact]:type-[inherit] [&_.typeset-compact]:[color:inherit] [&_p]:inline [&_p]:my-0 [&_p]:type-[inherit] [&_p]:[color:inherit]">
            {children}
          </div>
        }
      />
    </li>
  );
}
