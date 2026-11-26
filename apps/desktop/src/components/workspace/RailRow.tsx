import { EndSlot } from "@/components/ui/EndSlot";
import { endMarks } from "@/components/ui/lineEnd";
import { createElement, type HTMLAttributes, type ReactNode } from "react";
import clsx from "clsx";
import { LIST_ROW, type RowBinding } from "@/components/ui/ListRow";
import { RowShortcut, type ShortcutKeys } from "@/components/ui/Kbd";
import { RAIL_LANE } from "@/components/workspace/railLane";
import { pressableRow } from "@/lib/dom/rowButton";
import { ELEMENT_NAME, type ElementName } from "@/lib/dom/htmlTags";

const RAIL_ROW_LOOK = {
  update: "sidebar-update",
  automation: "sidebar-update automation-rail__row",
  automationResult: "automation-rail__row automation-rail__result",
  memoryResult: "memory-search__row",
  space: "spaces__row"
} as const;
type RailRowLook = keyof typeof RAIL_ROW_LOOK;

type DataAttributes = { readonly [name: `data-${string}`]: string | undefined };

export function RailRow({
  kind = "session",
  look,
  bind,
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
    kind === RAIL_ROW_KIND.nav && !editing ? "workspace-rail__nav-row" : "workspace-rail__session",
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
        data-rail-dot={markData?.["data-lane"] === RAIL_LANE.dot ? "" : undefined}
      >
        {mark !== undefined && (
          <span className="workspace-rail__session-mark list-row__lead" aria-hidden {...markData}>
            {mark}
          </span>
        )}
        {children}
      </div>
    );
  const nav = kind === RAIL_ROW_KIND.nav;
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
      ...bind,
      ...rest,
      ...(pressable ? pressableRow(rest.onKeyDown) : {}),
      ...(as === ELEMENT_NAME.button ? { type: "button" } : {}),
      ...(active === undefined
        ? {}
        : {
            "data-active": active ? "true" : undefined,
            "aria-current": active ? "page" : undefined
          }),
      ...endMarks(trailing === undefined ? undefined : { kind: "value", node: trailing }),
      "data-rail-density": density,
      "data-rail-mark": mark !== undefined ? "" : undefined,
      "data-rail-dot": markData?.["data-lane"] === RAIL_LANE.dot ? "" : undefined,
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

const RAIL_ROW_KIND = { session: "session", nav: "nav" } as const;
type RailRowKind = (typeof RAIL_ROW_KIND)[keyof typeof RAIL_ROW_KIND];
