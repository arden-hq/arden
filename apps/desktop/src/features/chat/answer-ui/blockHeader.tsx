import type { ReactNode } from "react";

export function BlockHeader({
  title,
  subtitle
}: {
  readonly title: ReactNode;
  readonly subtitle?: ReactNode;
}): React.JSX.Element {
  return (
    <div className="au-header">
      <div className="au-header__title">{title}</div>
      {subtitle ? <div className="au-header__sub">{subtitle}</div> : null}
    </div>
  );
}
