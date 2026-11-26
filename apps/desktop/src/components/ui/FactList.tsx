import "@/components/layout/fact-list.css";
import "@/components/ui/fact-list.css";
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
import { fieldHostAttributes } from "@/components/ui/fieldHost";
import clsx from "clsx";
import { FactValueContext } from "@/lib/markdown/proseLinkContext";
import { pillAttributes } from "@/components/ui/pill";
import { Tooltip } from "@/components/ui/Tooltip";

type FactKind = "text" | "line" | "code" | "chips";
const FactDocumentContext = createContext(false);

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
    <FactDocumentContext value={layout === FACT_LIST_LAYOUT.document}>
      <dl className="fact-list" data-kind={kind} data-layout={layout}>
        {children}
      </dl>
    </FactDocumentContext>
  );
}

const FACT_LIST_LAYOUT = {
  columns: "columns",
  spread: "spread",
  headline: "headline",
  summary: "summary",
  document: "document"
} as const;
type FactListLayout = (typeof FACT_LIST_LAYOUT)[keyof typeof FACT_LIST_LAYOUT];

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
  const document = use(FactDocumentContext);
  const content = (
    <>
      <dt title={typeof label === "string" ? label : undefined}>
        {lead !== undefined && <span className="fact__lead">{lead}</span>}
        <span className="fact__key">{label}</span>
      </dt>
      <dd>
        <FactValueContext value>
          {document ? (
            <>
              <div className="fact__content">{children}</div>
              <span className="fact__end">{end}</span>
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
        className={clsx("fact", field.className, className)}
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
      className={clsx("fact", className)}
      data-kind={kind}
      data-depth={depth || undefined}
    >
      {content}
    </div>
  );
}

export function FactField({ children }: { children: ReactNode }): React.JSX.Element {
  return <span className="fact-field">{children}</span>;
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
  const Value = use(FactDocumentContext) ? "div" : "span";
  if (onEdit) {
    return (
      <button
        type="button"
        className="fact-value list-row__value"
        data-kind={kind}
        aria-label={label}
        onClick={onEdit}
      >
        {children}
      </button>
    );
  }
  return (
    <Value className="fact-value list-row__value" data-kind={kind}>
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

export function FactChips({
  className,
  children,
  ...rest
}: Omit<HTMLAttributes<HTMLUListElement>, "children"> & {
  children: ReactNode;
}): React.JSX.Element {
  return (
    <ul {...rest} className={clsx("fact-strip", className)}>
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
            className={clsx(pill.className, "fact-stamp")}
          >
            {children}
          </button>
        ) : (
          <span {...pill} className={clsx(pill.className, "fact-stamp")}>
            {children}
          </span>
        )}
      </Tooltip>
    </li>
  );
}
