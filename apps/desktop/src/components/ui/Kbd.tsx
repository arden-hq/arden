import clsx from "clsx";
import type { HTMLAttributes } from "react";
import { shortcutKeys } from "@/lib/format/shortcut";

interface KbdProps extends Omit<HTMLAttributes<HTMLElement>, "children"> {
  keys: ShortcutKeys;
  variant?: KbdPropsVariant;
  joint?: boolean;
}

type KbdPropsVariant = "key" | "text";

const KBD_KEY_CLASS =
  "kbd min-w-[var(--kbd-size)] h-[var(--kbd-size)] px-[var(--kbd-inline-padding)] inline-flex items-center justify-center rounded-[var(--kbd-radius)] text-muted bg-[var(--well)] [font:var(--type-control)] [font-size:var(--kbd-font-size)] align-middle whitespace-nowrap select-none";
const KBD_TEXT_CLASS =
  "kbd min-w-0 h-auto p-0 bg-transparent text-inherit [font:inherit] tabular-nums";

export function Kbd({
  keys,
  variant = "key",
  joint = false,
  className,
  ...rest
}: KbdProps): React.JSX.Element | null {
  const caps = typeof keys === "string" ? shortcutKeys(keys) : keys;
  if (caps.length === 0) return null;
  if (variant === "text" || joint || caps.length === 1) {
    const isText = variant === "text";
    return (
      <kbd
        className={clsx(
          isText ? KBD_TEXT_CLASS : KBD_KEY_CLASS,
          joint && "pl-1 pr-[calc(var(--space-1-5)-0.08em)] tracking-[var(--tracking-caps)]",
          className
        )}
        data-variant={isText ? "text" : undefined}
        data-joint={joint || undefined}
        {...rest}
      >
        {caps.join("")}
      </kbd>
    );
  }
  return (
    <span
      className={clsx("inline-flex items-center justify-end gap-1 leading-none", className)}
      role={rest["aria-label"] === undefined ? undefined : "group"}
      {...rest}
    >
      {caps.map((cap, index) => (
        <kbd className={KBD_KEY_CLASS} key={`${cap}-${index}`}>
          {cap}
        </kbd>
      ))}
    </span>
  );
}

export type ShortcutKeys = string | readonly string[];

export function RowShortcut({ keys }: { keys: ShortcutKeys }): React.JSX.Element {
  return <Kbd keys={keys} joint className="list-row__shortcut" />;
}

export function MenuShortcut({
  keys,
  rich = false
}: {
  keys: ShortcutKeys;
  rich?: boolean;
}): React.JSX.Element {
  return (
    <span className="arden-context-menu__shortcut" data-rich={rich || undefined} aria-hidden="true">
      <Kbd keys={keys} />
    </span>
  );
}
