import {
  createContext,
  use,
  type ButtonHTMLAttributes,
  type JSX,
  type ReactNode,
  type Ref
} from "react";
import clsx from "clsx";
import { ChevronRight } from "@/components/icons";
import { ChoiceCheck } from "@/components/ui/ChoiceCheck";
import { ICON } from "@/lib/theme/icons";
import { MenuShortcut } from "@/components/ui/Kbd";
import { LIST_ROW } from "@/components/ui/ListRow";
import { Button } from "@/components/ui/Button";
import { X } from "@/components/icons";

const MenuAppearanceContext = createContext<"rail" | undefined>(undefined);

export function MenuHeading({ children }: { children: ReactNode }): JSX.Element {
  return (
    <div className="py-1 px-[var(--menu-row-inset)] overflow-hidden text-muted text-metadata text-ellipsis whitespace-nowrap">
      {children}
    </div>
  );
}

export function MenuItemScope({
  appearance,
  children
}: {
  appearance: "rail";
  children: ReactNode;
}): JSX.Element {
  return <MenuAppearanceContext value={appearance}>{children}</MenuAppearanceContext>;
}

interface MenuRowProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  ref?: Ref<HTMLButtonElement> | undefined;
  leading?: ReactNode | undefined;
  gutter?: boolean | undefined;
  rich?: boolean | undefined;
  trailing?: ReactNode | undefined;
  shortcut?: string | readonly string[] | undefined;
  children: ReactNode;
}

interface MenuItemProps extends MenuRowProps {
  dense?: boolean;
  tall?: boolean;
  sub?: boolean | undefined;
  lane?: boolean | undefined;
  checked?: boolean | undefined;
}

function rowDensity(dense: boolean | undefined, tall: boolean | undefined) {
  if (dense) return "compact";
  if (tall) return "tall";
  return undefined;
}

function Gutter({ children }: { children: ReactNode }) {
  return <span className="arden-context-menu__lead">{children}</span>;
}

export function MenuItem({
  ref,
  leading,
  dense,
  tall,
  rich = false,
  gutter = true,
  sub = false,
  lane = false,
  checked,
  trailing,
  shortcut,
  type,
  className,
  children,
  ...rest
}: MenuItemProps): React.JSX.Element {
  const appearance = use(MenuAppearanceContext);
  return (
    <button
      ref={ref}
      type={type ?? "button"}
      data-density={rowDensity(dense, tall)}
      data-appearance={appearance}
      data-rich={rich || undefined}
      role="menuitem"
      className={clsx(LIST_ROW, "menu-row", className)}
      {...rest}
      {...(checked === undefined ? {} : { role: "menuitemradio", "aria-checked": checked })}
    >
      {leading != null || (!rich && gutter) ? <Gutter>{leading}</Gutter> : null}
      {rich ? children : <span className="truncate min-w-0 flex-1">{children}</span>}
      {shortcut !== undefined && <MenuShortcut keys={shortcut} rich={rich} />}
      {trailing}
      {lane ? (
        <span
          className="arden-context-menu__sub-glyph ms-auto"
          data-empty={sub || checked ? undefined : ""}
          aria-hidden="true"
        >
          {sub ? <ChevronRight size={ICON.SM} aria-hidden /> : null}
          {!sub && checked ? <ChoiceCheck /> : null}
        </span>
      ) : null}
    </button>
  );
}

export function ContextMenuItem({ leading, ...rest }: MenuItemProps): React.JSX.Element {
  return <MenuItem leading={leading} gutter={leading != null} lane {...rest} />;
}

export function MenuFieldRow({
  leading,
  shortcut,
  className,
  children
}: {
  leading?: ReactNode | undefined;
  shortcut?: string | readonly string[] | undefined;
  className?: string | undefined;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <div className={clsx(LIST_ROW, "menu-row", className)}>
      {leading != null && <Gutter>{leading}</Gutter>}
      {children}
      {shortcut !== undefined && <MenuShortcut keys={shortcut} rich />}
      <span className="arden-context-menu__sub-glyph ms-auto" data-empty="" aria-hidden="true" />
    </div>
  );
}

export function MenuItemTitle({ children }: { children: ReactNode }): JSX.Element {
  return <span className="flex-auto min-w-0 truncate">{children}</span>;
}

export function MenuItemDetail({ children }: { children: ReactNode }): JSX.Element {
  return <span className="flex-none text-muted text-metadata">{children}</span>;
}

export function MenuRowWithClose({
  closeLabel,
  onClose,
  onKeyDown,
  selected,
  className,
  ...rest
}: Omit<MenuItemProps, "leading" | "trailing"> & {
  closeLabel: string;
  onClose: () => void;
  selected?: boolean | undefined;
}): JSX.Element {
  return (
    <div
      className="relative flex items-center [&:hover>.menu-row]:[--row-rest-bg:var(--state-hover-bg)] [&:hover>.menu-row]:text-ink"
      role="none"
      data-reveal-scope
    >
      <MenuItem
        rich
        gutter={false}
        tabIndex={-1}
        aria-keyshortcuts="Delete"
        data-selected={selected ? "true" : undefined}
        className={clsx("w-full pe-8", className)}
        {...rest}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (event.defaultPrevented) return;
          if (event.key !== "Delete" && event.key !== "Backspace") return;
          event.preventDefault();
          const row = event.currentTarget.parentElement;
          const next = row?.nextElementSibling ?? row?.previousElementSibling;
          next?.querySelector<HTMLElement>(".menu-row")?.focus();
          onClose();
        }}
      />
      <span className="absolute end-1.5 top-1/2 flex -translate-y-1/2 items-center" data-reveal>
        <Button
          iconOnly
          size="2xs"
          iconTone="faint"
          tooltipDisabled
          tabIndex={-1}
          aria-label={closeLabel}
          onClick={onClose}
        >
          <X size={ICON.XS} aria-hidden />
        </Button>
      </span>
    </div>
  );
}
