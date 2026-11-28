import {
  createContext,
  use,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type ReactNode,
  type Ref
} from "react";
import { ListRow } from "@/components/ui/ListRow";
import type { PresenceInertProps } from "@/lib/motion/presence";
import clsx from "clsx";
import { FactValueContext } from "@/lib/markdown/proseLinkContext";
import { pillAttributes } from "@/components/ui/pill";
import { Tooltip } from "@/components/ui/Tooltip";
import { withCssVars } from "@/lib/dom/cssVars";

function fieldHostAttributes({ editing }: { editing: boolean }): {
  className: string;
  "data-editing": string | undefined;
} {
  return {
    className: "arden-field-host",
    "data-editing": editing ? "" : undefined
  };
}

type FactKind = "text" | "line" | "code" | "chips";
const FactListContext = createContext<{ layout: FactListLayout; kind: FactKind }>({
  layout: "columns",
  kind: "text"
});

const LIST_LAYOUT_CLASS: Record<FactListLayout, string> = {
  columns: "grid grid-cols-[fit-content(40%)_minmax(0,1fr)] gap-x-4 gap-y-0.5",
  spread: "grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-0.5",
  summary: "grid grid-cols-3 gap-3 py-4 border-y border-line",
  headline: "block",
  document:
    "grid grid-cols-[fit-content(40%)_minmax(0,1fr)] gap-x-4 gap-y-0.5 [--row-content-inset:var(--space-2)] [--row-hang-edge:var(--space-2)] [--list-row-pad-block:var(--space-0-5)] [&_.list-row:not(.fact)]:[--row-gap:var(--row-gap-tight)] [&_.list-row:not(.fact)]:self-start [&_.list-row:not(.fact)]:justify-start [&_.list-row:not(.fact)]:my-0! [&_.badge]:max-w-full"
};

const DEPTH_PAD: Record<number, string> = {
  1: "pl-3",
  2: "pl-6",
  3: "pl-9"
};

export function FactList({
  kind = "text",
  layout = "columns",
  children
}: {
  kind?: FactKind;
  layout?: FactListLayout;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <FactListContext value={{ layout, kind }}>
      <dl
        className={clsx(
          "fact-list my-0 text-ink-soft text-label leading-[var(--leading-body)]",
          LIST_LAYOUT_CLASS[layout]
        )}
        data-kind={kind}
        data-layout={layout}
      >
        {children}
      </dl>
    </FactListContext>
  );
}

type FactListLayout = "columns" | "spread" | "headline" | "summary" | "document";

export function Fact({
  label,
  lead,
  depth = 0,
  kind,
  className,
  editing = false,
  end,
  children,
  ...rest
}: Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
  label: ReactNode;
  lead?: ReactNode;
  depth?: number;
  kind?: FactKind;
  editing?: boolean;
  end?: ReactNode;
  children?: ReactNode;
}): React.JSX.Element {
  const { layout, kind: listKind } = use(FactListContext);
  const document = layout === "document";
  const stacked = layout === "summary" || layout === "headline";
  const effectiveKind = kind ?? listKind;
  const depthClass = depth === 1 || depth === 2 || depth === 3 ? DEPTH_PAD[depth] : undefined;
  let dtPad = "min-h-[var(--control-size-xs)] py-[calc((var(--control-size-xs)-1lh)/2)]";
  if (stacked) dtPad = "p-0 min-h-0";
  else if (document) dtPad = "min-h-[var(--control-size-xs)] py-0";
  const dtClass = clsx(
    "flex items-start gap-2 min-w-0 my-0",
    document && editing ? "text-inherit" : "text-muted",
    dtPad,
    layout === "headline" && "order-1",
    depthClass
  );
  let ddPad = "min-h-[var(--control-size-xs)] py-[calc((var(--control-size-xs)-1lh)/2)]";
  if (stacked) ddPad = "p-0 min-h-0";
  else if (document)
    ddPad =
      "grid grid-cols-[minmax(0,1fr)_var(--control-size-xs)] gap-0 min-h-[var(--control-size-xs)] py-0";
  const ddClass = clsx(
    "min-w-0 my-0 [overflow-wrap:anywhere]",
    ddPad,
    effectiveKind === "line" && "truncate",
    effectiveKind === "code" && "type-code whitespace-pre-wrap",
    effectiveKind === "chips" && "flex flex-wrap items-center gap-1 py-0",
    layout === "spread" && "text-right",
    layout === "summary" && "text-ink text-subsection font-medium tabular-nums",
    layout === "headline" &&
      "text-ink font-sans text-[length:var(--text-display-title)] font-medium leading-[var(--leading-display-title)] tabular-nums"
  );
  const content = (
    <>
      <dt className={dtClass} title={typeof label === "string" ? label : undefined}>
        {lead !== undefined && (
          <span className="grid flex-none place-items-center w-4 h-[1lh]">{lead}</span>
        )}
        <span
          className={clsx(
            "min-w-0 [overflow-wrap:anywhere]",
            document &&
              "has-[>.fact-field]:flex-1 [&>.fact-field]:[contain:inline-size] [&>.fact-field]:[contain-intrinsic-inline-size:4rem]"
          )}
        >
          {label}
        </span>
      </dt>
      <dd className={ddClass}>
        <FactValueContext value>
          {document ? (
            <>
              <div className="fact__content min-w-0">{children}</div>
              <span className="flex justify-end items-start w-[var(--control-size-xs)] min-h-[var(--control-size-xs)]">
                {end}
              </span>
            </>
          ) : (
            children
          )}
        </FactValueContext>
      </dd>
    </>
  );
  if (document) {
    const field = fieldHostAttributes({ editing });
    return (
      <ListRow
        {...rest}
        {...field}
        className={clsx(
          "fact grid! col-span-full grid-cols-subgrid [column-gap:inherit]! items-start! my-0! leading-[var(--control-size-xs)]!",
          field.className,
          className
        )}
        data-kind={kind}
        data-depth={depth ? String(depth) : undefined}
        interactive
        reveal
        hang
      >
        {content}
      </ListRow>
    );
  }
  return (
    <div
      {...rest}
      className={clsx("fact", stacked ? "flex flex-col gap-1 min-w-0" : "contents", className)}
      data-kind={kind}
      data-depth={depth || undefined}
    >
      {content}
    </div>
  );
}

export function FactField({ children }: { children: ReactNode }): React.JSX.Element {
  const { layout } = use(FactListContext);
  return (
    <span
      className={clsx(
        "fact-field flex flex-1 [&>.arden-field]:flex-1 [&>.arden-field]:min-w-0 [&>.arden-field]:ms-[calc(-1*var(--hang-start))]",
        layout === "document" ? "min-w-[min(4rem,100%)] min-h-[var(--control-size-xs)]" : "min-w-0"
      )}
    >
      {children}
    </span>
  );
}

export function FactValue({
  onEdit,
  label,
  kind = "text",
  children
}: {
  onEdit?: (() => void) | undefined;
  label?: string | undefined;
  kind?: "text" | "chips" | "list";
  children: ReactNode;
}): React.JSX.Element {
  const { layout } = use(FactListContext);
  const document = layout === "document";
  const Value = document ? "div" : "span";
  let valueClass =
    "flex flex-1 min-w-0 items-center [&>.arden-button]:flex-1 [&>.arden-button]:min-w-0 [&>.arden-button]:justify-start! [&>.arden-button]:ms-[calc(-1*var(--hang-start)*var(--hang-ink))] [&>.arden-button]:text-inherit! [&>.arden-button]:type-[inherit]!";
  if (document) {
    let displayClass = "block";
    if (kind === "chips") displayClass = "flex flex-wrap items-center gap-[var(--pill-gap)]";
    else if (kind === "list") displayClass = "grid gap-0.5";
    valueClass = clsx(
      "w-full min-h-[var(--control-size-xs)] p-0 text-inherit type-[inherit] [line-height:inherit] text-start",
      displayClass
    );
  }
  const hangStyle =
    document && kind === "chips"
      ? withCssVars({ "--row-value-hang": "var(--pill-pad)" })
      : undefined;
  if (onEdit) {
    return (
      <button
        type="button"
        className={clsx("list-row__value", valueClass)}
        style={hangStyle}
        data-kind={kind}
        aria-label={label}
        onClick={onEdit}
      >
        {children}
      </button>
    );
  }
  return (
    <Value className={clsx("list-row__value", valueClass)} style={hangStyle} data-kind={kind}>
      {children}
    </Value>
  );
}

export function FactAction({
  onClick,
  presence,
  children
}: {
  onClick: () => void;
  presence: PresenceInertProps;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <ListRow as="button" hang quiet sizing="content" {...presence} onClick={onClick}>
      {children}
    </ListRow>
  );
}

const CHIP_BUTTON_CLASS = String.raw`text-left transition-[background-color,color] duration-fast ease-out hover:bg-fill-selected! hover:text-ink! focus-visible:bg-fill-selected! focus-visible:text-ink! hover:[&_.steps-ring:not([data-all])_.steps-ring\_\_arc]:stroke-[color:var(--ink)]!`;

export function FactChips({
  className,
  children,
  ...rest
}: Omit<HTMLAttributes<HTMLUListElement>, "children"> & {
  children: ReactNode;
}): React.JSX.Element {
  return (
    <ul {...rest} className={clsx("flex flex-wrap gap-y-1.5 gap-x-2 list-none", className)}>
      {children}
    </ul>
  );
}

export function FactChip({
  detail,
  onClick,
  ref,
  children,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "type"> & {
  detail?: string | undefined;
  ref?: Ref<HTMLButtonElement>;
  children: ReactNode;
}): React.JSX.Element {
  const pill = pillAttributes({ icon: true });
  return (
    <li>
      <Tooltip label={detail ?? ""} disabled={detail === undefined}>
        {onClick || rest["aria-haspopup"] ? (
          <button
            type="button"
            {...rest}
            {...pill}
            ref={ref}
            onClick={onClick}
            className={clsx(pill.className, CHIP_BUTTON_CLASS)}
          >
            {children}
          </button>
        ) : (
          <span
            {...pill}
            className={clsx(
              pill.className,
              "text-left transition-[background-color,color] duration-fast ease-out"
            )}
          >
            {children}
          </span>
        )}
      </Tooltip>
    </li>
  );
}
