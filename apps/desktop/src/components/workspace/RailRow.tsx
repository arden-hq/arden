import "@/components/layout/rail-list.css";
import { EndSlot } from "@/components/ui/EndSlot";
import { endMarks } from "@/components/ui/lineEnd";
import { createElement, type HTMLAttributes, type ReactNode } from "react";
import clsx from "clsx";
import { LIST_ROW, type RowBinding } from "@/components/ui/ListRow";
import { RowShortcut, type ShortcutKeys } from "@/components/ui/Kbd";
import { pressableRow } from "@/lib/dom/rowButton";

type ElementName = "button" | "div";

const RAIL_ROW_LOOK = {
  update: "sidebar-update",
  memoryResult: "memory-search__row",
  space: "spaces__row"
} as const;
type RailRowLook = keyof typeof RAIL_ROW_LOOK;

type DataAttributes = { readonly [name: `data-${string}`]: string | undefined };

export function RailSearchLabel({
  text,
  normalizedText,
  query
}: {
  text: string;
  normalizedText: string;
  query: string | undefined;
}): ReactNode {
  if (!query) return text;
  const start = normalizedText.indexOf(query);
  if (start < 0) return text;
  const end = start + query.length;
  return (
    <>
      {text.slice(0, start)}
      <b className="text-ink font-semibold">{text.slice(start, end)}</b>
      {text.slice(end)}
    </>
  );
}

export function RailSearchMeta({
  format = "compact",
  children
}: {
  format?: "compact" | "tabular";
  children: ReactNode;
}): React.JSX.Element {
  return (
    <span
      className={`max-w-28 truncate text-muted ${
        format === "compact"
          ? "type-[var(--weight-medium)_var(--text-metadata)/var(--leading-metadata)_var(--sans)]"
          : "text-[length:var(--text-metadata)] font-medium tabular-nums"
      }`}
      data-format={format}
    >
      {children}
    </span>
  );
}

export function RailRow({
  kind = "session",
  look,
  bind,
  density = "regular",
  as = "button",
  mark,
  markData,
  muted = false,
  label,
  detail,
  detailTone,
  trailing,
  shortcut,
  active,
  editing = false,
  pressable = false,
  className,
  children,
  ...rest
}: Omit<HTMLAttributes<HTMLElement>, "children" | "style"> &
  DataAttributes & {
    kind?: RailRowKind;
    look?: RailRowLook | undefined;
    bind?: Omit<RowBinding, "ref"> | undefined;
    density?: "regular" | "space" | "detail";
    ref?: ((element: HTMLElement | null) => void) | undefined;
    as?: ElementName;
    mark?: ReactNode;
    markData?: DataAttributes | undefined;
    muted?: boolean | undefined;
    pressable?: boolean | undefined;
    label?: ReactNode;
    detail?: ReactNode;
    detailTone?: string | undefined;
    trailing?: ReactNode;
    shortcut?: ShortcutKeys | undefined;
    active?: boolean | undefined;
    editing?: boolean;
    children?: ReactNode;
  }): React.JSX.Element {
  const rowClassName = clsx(
    kind === "nav" && !editing ? "workspace-rail__nav-row" : "workspace-rail__session",
    LIST_ROW,
    "rail-track-row",
    editing && "workspace-rail__session--rename inline-edit-host",
    look && RAIL_ROW_LOOK[look],
    className
  );
  if (editing)
    return (
      <div
        {...bind}
        {...rest}
        className={rowClassName}
        data-rail-density={density}
        data-rail-mark={mark !== undefined ? "" : undefined}
        data-rail-dot={markData?.["data-lane"] === "dot" ? "" : undefined}
      >
        {mark !== undefined && (
          <span
            className="workspace-rail__session-mark list-row__lead [--row-lead-end:0px]"
            aria-hidden
            {...markData}
          >
            {mark}
          </span>
        )}
        {children}
      </div>
    );
  const nav = kind === "nav";
  const detailToneClass = detailToneClassOf(detailTone);
  const trailingInLabel =
    !nav && detail !== undefined && density === "space" && shortcut === undefined;
  const endTrailing = trailingInLabel ? undefined : trailing;
  let title: ReactNode;
  if (nav) title = <span className="truncate">{label}</span>;
  else if (detail === undefined) title = <span className="min-w-0 truncate">{label}</span>;
  else
    title = (
      <span className="grid grid-cols-[minmax(0,1fr)] min-w-0 transition-[translate] duration-[var(--motion-sheet)] ease-[var(--motion-text-swap-ease)] motion-reduce:transition-none has-[>small:empty]:[translate:0_calc(var(--text-metadata)*var(--leading-metadata)/2)]">
        {trailingInLabel && trailing !== undefined ? (
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate" data-rail-label>
              {label}
            </span>
            <span className="flex flex-none items-center">{trailing}</span>
          </span>
        ) : (
          <span className="min-w-0 truncate" data-rail-label>
            {label}
          </span>
        )}
        <small
          className={clsx(
            "min-h-[calc(var(--text-metadata)*var(--leading-metadata))] truncate text-[length:var(--text-metadata)] leading-[var(--leading-metadata)] not-empty:[animation:sidebarFlyoutSwap_var(--motion-sheet)_var(--motion-text-swap-ease)_backwards] motion-reduce:animate-none",
            muted ? "text-whisper" : detailToneClass
          )}
          data-tone={detailTone}
        >
          {detail}
        </small>
      </span>
    );
  const markClass = clsx(
    "workspace-rail__session-mark list-row__lead [--row-lead-end:0px]",
    look === "space" &&
      "relative overflow-visible [&_.space-mark]:absolute [&_.space-mark]:top-1/2 [&_.space-mark]:left-[calc(var(--icon-size)/2-var(--space-mark-size)/2)] [&_.space-mark]:[translate:0_-50%]"
  );
  return createElement(
    as,
    {
      ...bind,
      ...rest,
      ...(pressable ? pressableRow(rest.onKeyDown) : {}),
      ...(as === "button" ? { type: "button" } : {}),
      ...(active === undefined
        ? {}
        : {
            "data-active": active ? "true" : undefined,
            "aria-current": active ? "page" : undefined
          }),
      ...endMarks(endTrailing === undefined ? undefined : { kind: "value", node: endTrailing }),
      "data-rail-density": density,
      "data-rail-mark": mark !== undefined ? "" : undefined,
      "data-rail-muted": muted || undefined,
      "data-rail-dot": markData?.["data-lane"] === "dot" ? "" : undefined,
      "data-rail-end": endTrailing !== undefined || shortcut !== undefined ? "" : undefined,
      className: rowClassName
    },
    mark !== undefined &&
      (nav ? (
        <span className={markClass}>{mark}</span>
      ) : (
        <span className={markClass} aria-hidden {...markData}>
          {mark}
        </span>
      )),
    label !== undefined && title,
    children,
    (endTrailing !== undefined || shortcut !== undefined) && (
      <EndSlot
        part="rail-row"
        end={{
          kind: "value",
          node: (
            <>
              {endTrailing}
              {shortcut !== undefined && <RowShortcut keys={shortcut} />}
            </>
          )
        }}
      />
    )
  );
}

function detailToneClassOf(detailTone: string | undefined): string {
  if (detailTone === undefined) return "text-ink-secondary";
  switch (detailTone) {
    case "live":
      return "text-[color:var(--accent-ink)]";
    case "need":
      return "text-warn";
    case "unread":
      return "text-ink-soft";
    case "quiet":
      return "text-whisper";
    default:
      return "text-ink-secondary";
  }
}

type RailRowKind = "session" | "nav";
