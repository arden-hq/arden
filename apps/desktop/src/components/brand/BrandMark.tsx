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
        className={clsx(
          "flex-none grid place-items-center rounded-tag text-ink-soft bg-[var(--card)] shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--ink)_8%,transparent)] text-metadata font-semibold leading-none",
          className
        )}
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
      className={clsx("flex-none block", logo.mono && "text-ink", className)}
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
