import type { ReactNode } from "react";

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
  const heading = (
    <h1 className="my-0 text-ink [font:var(--type-display-title)] tracking-[var(--tracking-title)] [overflow-wrap:anywhere] text-balance">
      {props.title}
    </h1>
  );
  return (
    <div className="mx-auto w-auto max-w-[var(--reading-width)] pt-14 pb-30 px-0">
      <Crumb className="mt-0 mx-0 mb-3 text-muted font-medium text-xs leading-[var(--leading-metadata)] lowercase">
        {props.crumb}
      </Crumb>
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
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5 min-w-0 [&>*]:min-w-0">
      {heading && <div>{heading}</div>}
      {properties}
      {notice && <div>{notice}</div>}
      <div className="layout-reading-document__body">{children}</div>
    </div>
  );
}
