import type { ReactNode } from "react";
import { Stack } from "@/components/layout/Layout";

export function BlockHeader({
  title,
  subtitle
}: {
  readonly title: ReactNode;
  readonly subtitle?: ReactNode;
}): React.JSX.Element {
  return (
    <Stack gap="hair">
      <div className="text-lg font-semibold [line-height:var(--leading-title)] [letter-spacing:var(--tracking-title)] text-ink">
        {title}
      </div>
      {subtitle ? <div className="[font:var(--type-meta)] text-muted">{subtitle}</div> : null}
    </Stack>
  );
}
