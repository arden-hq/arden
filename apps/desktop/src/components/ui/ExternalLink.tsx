import type { AnchorHTMLAttributes } from "react";
import clsx from "clsx";

export function ExternalLink({
  quiet = false,
  name = false,
  className,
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
      className={clsx(
        quiet &&
          "text-muted [font:var(--type-label)] underline decoration-line-strong underline-offset-[3px] transition-colors duration-fast ease-out hover:text-ink",
        name && "min-w-0 truncate text-inherit hover:underline hover:underline-offset-[3px]",
        className
      )}
      {...rest}
    />
  );
}
