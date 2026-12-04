import clsx from "clsx";
import type { ReactNode, Ref } from "react";
import { withCssVars } from "@/lib/dom/cssVars";
import { ICON } from "@/lib/theme/icons";
import { SpaceMark } from "./SpaceMark";
import { useSpaceMarkState } from "./spaceStates";

export function SpaceStateMark({
  spaceKey,
  size = ICON.SM,
  light = false
}: {
  readonly spaceKey: string;
  readonly size?: number | undefined;
  readonly light?: boolean | undefined;
}): React.JSX.Element {
  return (
    <SpaceMark spaceKey={spaceKey} state={useSpaceMarkState(spaceKey)} size={size} light={light} />
  );
}

export function SpaceName({
  spaceKey,
  size = ICON.SM,
  className,
  textRef,
  children
}: {
  readonly spaceKey: string;
  readonly size?: number | undefined;
  readonly className?: string | undefined;
  readonly textRef?: Ref<HTMLSpanElement> | undefined;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <span
      className={clsx("space-name", className)}
      style={withCssVars({ "--space-name-mark-size": `${size}px` })}
    >
      <SpaceStateMark spaceKey={spaceKey} size={size} />
      <span ref={textRef} className="space-name__text">
        {children}
      </span>
    </span>
  );
}
