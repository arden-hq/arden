import { createElement } from "react";
import type { ComponentPropsWithoutRef, KeyboardEvent, MouseEvent, ReactNode, Ref } from "react";
import { pressableRow } from "@/lib/dom/rowButton";

type PressElement = "div" | "tr";

type PressTargetProps = Omit<
  ComponentPropsWithoutRef<"div">,
  "onClick" | "onKeyDown" | "role" | "tabIndex"
> & {
  ref?: Ref<HTMLElement>;
  as?: PressElement;
  onPress: (event: MouseEvent<HTMLElement>) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  keys?: readonly string[];
  pressed?: boolean;
  children: ReactNode;
};

export function PressTarget({
  as = "div",
  onPress,
  pressed,
  onKeyDown,
  keys,
  children,
  ...rest
}: PressTargetProps): React.JSX.Element {
  return createElement(
    as,
    {
      ...rest,
      ...pressableRow(onKeyDown, keys),
      "aria-pressed": pressed,
      onClick: onPress
    },
    children
  );
}
