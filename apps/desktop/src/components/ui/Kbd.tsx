import clsx from "clsx";
import type { HTMLAttributes } from "react";
import { shortcutKeys } from "@/lib/format/shortcut";

interface KbdProps extends Omit<HTMLAttributes<HTMLElement>, "children"> {
  keys: ShortcutKeys;
  variant?: KbdPropsVariant;
  joint?: boolean;
}

const KBD_PROPS_VARIANT = { key: "key", text: "text" } as const;
type KbdPropsVariant = (typeof KBD_PROPS_VARIANT)[keyof typeof KBD_PROPS_VARIANT];

export function Kbd({
  keys,
  variant = "key",
  joint = false,
  className,
  ...rest
}: KbdProps): React.JSX.Element | null {
  const caps = typeof keys === "string" ? shortcutKeys(keys) : keys;
  if (caps.length === 0) return null;
  if (variant === KBD_PROPS_VARIANT.text || joint || caps.length === 1) {
    return (
      <kbd
        className={clsx("kbd", className)}
        data-variant={variant === KBD_PROPS_VARIANT.text ? "text" : undefined}
        data-joint={joint || undefined}
        {...rest}
      >
        {caps.join("")}
      </kbd>
    );
  }
  return (
    <span
      className={clsx("kbd-group", className)}
      role={rest["aria-label"] === undefined ? undefined : "group"}
      {...rest}
    >
      {caps.map((cap, index) => (
        <kbd className="kbd" key={`${cap}-${index}`}>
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
