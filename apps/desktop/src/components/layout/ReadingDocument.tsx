import type { ReactNode } from "react";
import "./reading-document.css";

export function ReadingDocument({
  heading,
  properties,
  notice,
  children
}: {
  heading?: ReactNode;
  properties?: ReactNode;
  notice?: ReactNode;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <div className="layout-reading-document">
      {heading && <div className="layout-reading-document__heading">{heading}</div>}
      {properties}
      {notice && <div className="layout-reading-document__notice">{notice}</div>}
      <div className="layout-reading-document__body">{children}</div>
    </div>
  );
}
