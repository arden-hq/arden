import type { ReactNode } from "react";
import "./reading-document.css";

type ReadingPageProps = {
  title: string;
  crumb: ReactNode;
  children: ReactNode;
} & (
  | {
      kind: "read";
      properties?: ReactNode;
      notice?: ReactNode;
    }
  | { kind: "source" }
);

export function ReadingPage(props: ReadingPageProps): React.JSX.Element {
  const reading = props.kind === "read";
  const Crumb = reading ? "div" : "p";
  const heading = <h1 className="layout-reading-page__title">{props.title}</h1>;
  return (
    <div className="layout-reading-page reading-column">
      <Crumb className="layout-reading-page__crumb">{props.crumb}</Crumb>
      {reading ? (
        <ReadingDocument heading={heading} properties={props.properties} notice={props.notice}>
          {props.children}
        </ReadingDocument>
      ) : (
        <>
          {heading}
          {props.children}
        </>
      )}
    </div>
  );
}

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
