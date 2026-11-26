import type { AnchorHTMLAttributes } from "react";

export function SkipLink(props: AnchorHTMLAttributes<HTMLAnchorElement>): React.JSX.Element {
  return <a {...props} />;
}
