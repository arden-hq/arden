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
      <div className="au-header__title">{title}</div>
      {subtitle ? <div className="au-header__sub">{subtitle}</div> : null}
    </Stack>
  );
}
