import { EndSlot } from "@/components/ui/EndSlot";
import { endMarks } from "@/components/ui/lineEnd";
import { createElement, type HTMLAttributes, type ReactNode } from "react";
import clsx from "clsx";
import { LIST_ROW } from "@/components/ui/ListRow";
import { RowShortcut, type ShortcutKeys } from "@/components/ui/Kbd";

type DataAttributes = { readonly [name: `data-${string}`]: string | undefined };

export function RailRow({
  kind = "session",
  density = "regular",
  as = "button",
  mark,
  markData,
  label,
  detail,
  detailTone,
  trailing,
  shortcut,
  active,
  editing = false,
  className,
  children,
  ...rest
}: Omit<HTMLAttributes<HTMLElement>, "children" | "style"> &
  DataAttributes & {
    kind?: "session" | "nav";
    density?: "regular" | "space" | "detail";
    ref?: ((element: HTMLElement | null) => void) | undefined;
    as?: "button" | "div";
    mark?: ReactNode;
    markData?: DataAttributes | undefined;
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
    className
  );
  if (editing)
    return (
      <div
        {...rest}
        className={rowClassName}
        data-rail-density={density}
        data-rail-mark={mark !== undefined ? "" : undefined}
        data-rail-dot={markData?.["data-lane"] === "dot" ? "" : undefined}
      >
        {mark !== undefined && (
          <span className="workspace-rail__session-mark list-row__lead" aria-hidden {...markData}>
            {mark}
          </span>
        )}
        {children}
      </div>
    );
  const nav = kind === "nav";
  let title: ReactNode;
  if (nav) title = <span className="truncate">{label}</span>;
  else if (detail === undefined)
    title = <span className="workspace-rail__session-title">{label}</span>;
  else
    title = (
      <span className="sidebar-elsewhere__text">
        <span className="workspace-rail__session-title">{label}</span>
        <small data-tone={detailTone}>{detail}</small>
      </span>
    );
  return createElement(
    as,
    {
      ...rest,
      ...(as === "button" ? { type: "button" } : {}),
      ...(active === undefined
        ? {}
        : {
            "data-active": active ? "true" : undefined,
            "aria-current": active ? "page" : undefined
          }),
      ...endMarks(trailing === undefined ? undefined : { kind: "value", node: trailing }),
      "data-rail-density": density,
      "data-rail-mark": mark !== undefined ? "" : undefined,
      "data-rail-dot": markData?.["data-lane"] === "dot" ? "" : undefined,
      "data-rail-end": trailing !== undefined || shortcut !== undefined ? "" : undefined,
      className: rowClassName
    },
    mark !== undefined &&
      (nav ? (
        <span className="workspace-rail__session-mark list-row__lead">{mark}</span>
      ) : (
        <span className="workspace-rail__session-mark list-row__lead" aria-hidden {...markData}>
          {mark}
        </span>
      )),
    label !== undefined && title,
    children,
    (trailing !== undefined || shortcut !== undefined) && (
      <EndSlot
        part="rail-row"
        end={{
          kind: "value",
          node: (
            <>
              {trailing}
              {shortcut !== undefined && <RowShortcut keys={shortcut} />}
            </>
          )
        }}
      />
    )
  );
}
