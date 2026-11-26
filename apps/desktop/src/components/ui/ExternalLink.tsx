import type { AnchorHTMLAttributes } from "react";
import "./external-link.css";

export function ExternalLink({
  quiet = false,
  name = false,
  ...rest
}: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "name"> & {
  quiet?: boolean;
  name?: boolean;
}): React.JSX.Element {
  return (
    <a
      target="_blank"
      rel="noopener noreferrer"
      data-quiet={quiet || undefined}
      data-name={name || undefined}
      {...rest}
    />
  );
}
