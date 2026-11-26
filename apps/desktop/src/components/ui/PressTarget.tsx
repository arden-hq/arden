import { createElement } from "react";
import type { ComponentPropsWithoutRef, KeyboardEvent, MouseEvent, ReactNode, Ref } from "react";
import { pressableRow } from "@/lib/dom/rowButton";

const PRESS_ELEMENT = { div: "div", tr: "tr" } as const;

type PressElement = (typeof PRESS_ELEMENT)[keyof typeof PRESS_ELEMENT];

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
  as = PRESS_ELEMENT.div,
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
