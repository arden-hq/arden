import type { AnchorHTMLAttributes } from "react";

export function ExternalLink(props: AnchorHTMLAttributes<HTMLAnchorElement>): React.JSX.Element {
  return <a target="_blank" rel="noopener noreferrer" {...props} />;
}
