import type { CSSProperties } from "react";

type StyleWithVars = CSSProperties & {
  readonly [customProperty: `--${string}`]: string | number | undefined;
};

export function withCssVars(style: StyleWithVars): CSSProperties {
  return style;
}
