import "@/components/layout/panel-rows.css";
import { useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import { LIST_ROWS_CAP, ListRow, ROW_LIST, type ListRowProps } from "@/components/ui/ListRow";
import { useScrollFade } from "@/components/ui/scrollFade";
import { MoreHorizontal } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import { LinkGlyphContext } from "@/lib/markdown/proseLinkContext";
import { withCssVars } from "@/lib/dom/cssVars";

export function PanelRow({
  className,
  editing,
  lead,
  label,
  children,
  ...rest
}: ListRowProps & { editing?: boolean }): React.JSX.Element {
  const hasLead = lead != null && lead !== false && lead !== "";
  return (
    <LinkGlyphContext value={!hasLead}>
      <ListRow
        className={clsx("panel-row", editing && "inline-edit-host", className)}
        data-panel-edit={editing ? "" : undefined}
        data-panel-lead={hasLead ? "" : undefined}
        lead={lead}
        label={label}
        {...rest}
      >
        {children == null || editing ? (
          children
        ) : (
          <span className="list-row__body">{children}</span>
        )}
      </ListRow>
    </LinkGlyphContext>
  );
}

type MoreRowProps = { hidden: number; onShow: () => void };

export function MoreRow(props: MoreRowProps): React.JSX.Element {
  return (
    <PanelListFrame>
      <div className="[--row-inset:0px] [--row-edge:0px] [--row-content-inset:max(0px,calc(var(--panel-content-inset)-var(--panel-fill-inset)))] p-[var(--panel-fill-inset)]">
        <MorePanelRow {...props} />
      </div>
    </PanelListFrame>
  );
}

function MorePanelRow({ hidden, onShow }: MoreRowProps) {
  return (
    <PanelRow
      as="button"
      quiet
      lead={<MoreHorizontal aria-hidden size={ICON.SM} />}
      label={`Show ${hidden} more`}
      onClick={onShow}
    />
  );
}

function PanelListFrame({
  heading,
  content,
  children
}: {
  heading?: string | undefined;
  content?: "files" | undefined;
  children: ReactNode;
}) {
  return (
    <div
      className="panel-list min-w-0 [.layout-body[data-body=list]>&]:[--panel-fill-inset:0px]"
      data-content={content}
    >
      {heading !== undefined && (
        <p className="my-0 pt-1 pb-0.5 ps-[calc(var(--panel-content-inset)+var(--panel-text-offset))] pe-[var(--panel-content-inset)] text-muted [font:var(--type-meta)] whitespace-nowrap">
          {heading}
        </p>
      )}
      {children}
    </div>
  );
}

export function PanelRows({
  rows,
  label,
  heading,
  content,
  end,
  onShowAll,
  full = false
}: {
  rows: ReactNode;
  label?: string | undefined;
  heading?: string;
  content?: "files";
  end?: ReactNode;
  onShowAll?: (() => void) | undefined;
  full?: boolean;
}): React.JSX.Element {
  const scroller = useRef<HTMLUListElement>(null);
  useScrollFade(scroller, !full);
  const [unfolded, setUnfolded] = useState(false);
  const folded = onShowAll !== undefined && Array.isArray(rows) && rows.length > LIST_ROWS_CAP;
  const hidden =
    full && !unfolded && onShowAll === undefined && Array.isArray(rows)
      ? Math.max(0, rows.length - LIST_ROWS_CAP)
      : 0;
  let shown = rows;
  if (folded) shown = (rows as ReactNode[]).slice(0, LIST_ROWS_CAP - 1);
  else if (hidden > 0) shown = (rows as ReactNode[]).slice(0, LIST_ROWS_CAP);
  return (
    <PanelListFrame heading={heading} content={content}>
      <ul
        ref={scroller}
        className={clsx(
          "panel-rows [--row-inset:0px] [--row-edge:0px] [--row-content-inset:max(0px,calc(var(--panel-content-inset)-var(--panel-fill-inset)))] p-[var(--panel-fill-inset)] [--scroll-edge-start:var(--space-4)] [--scroll-edge-end:var(--space-4)] flex! flex-col! gap-[var(--list-gap)] my-0 list-none [&>li]:min-w-0 [&>li>.empty-line]:py-1 [&>li>.empty-line]:px-[var(--row-content-inset)]",
          ROW_LIST,
          full
            ? "max-h-none overflow-visible"
            : "max-h-[calc(var(--panel-rows-cap)*var(--panel-row-pitch)+(var(--panel-rows-cap)-1)*var(--list-gap)+2*var(--space-1))] overflow-x-hidden overflow-y-auto"
        )}
        data-row-layout="panel"
        aria-label={label}
        style={withCssVars({ "--panel-rows-cap": LIST_ROWS_CAP })}
      >
        {shown}
        {hidden > 0 && (
          <li key="show-more">
            <MorePanelRow hidden={hidden} onShow={() => setUnfolded(true)} />
          </li>
        )}
        {folded && (
          <li key="show-all">
            <PanelRow
              as="button"
              quiet
              lead={<MoreHorizontal aria-hidden size={ICON.SM} />}
              label={`Show all ${(rows as ReactNode[]).length}`}
              onClick={onShowAll}
            />
          </li>
        )}
        {end}
      </ul>
    </PanelListFrame>
  );
}
