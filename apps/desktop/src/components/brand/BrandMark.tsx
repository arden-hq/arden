import clsx from "clsx";
import { BRAND_LOGOS, isBrandSlug } from "@/components/brand/logos";

export function BrandMark({
  slug,
  label,
  size = 20,
  className
}: {
  slug: string;
  label: string;
  size?: number;
  className?: string;
}): React.JSX.Element {
  if (!isBrandSlug(slug)) {
    return (
      <span
        className={clsx("arden-brand-mark", "is-fallback", className)}
        style={{ width: size, height: size }}
        aria-hidden="true"
      >
        {label.trim().charAt(0).toUpperCase()}
      </span>
    );
  }

  const logo = BRAND_LOGOS[slug];
  return (
    <svg
      className={clsx("arden-brand-mark", logo.mono && "is-mono", className)}
      viewBox={logo.viewBox}
      width={size}
      height={size}
      role="img"
      aria-label={label}
    >
      {logo.body}
    </svg>
  );
}
