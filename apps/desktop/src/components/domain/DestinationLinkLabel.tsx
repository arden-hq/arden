import { use, type ReactNode } from "react";
import { LinkGlyphContext } from "@/lib/markdown/proseLinkContext";

export function DestinationLinkLabel({
  icon,
  children
}: {
  icon: ReactNode;
  children: ReactNode;
}): React.JSX.Element {
  const showGlyph = use(LinkGlyphContext);
  if (!showGlyph) return <>{children}</>;
  const parts: readonly ReactNode[] = Array.isArray(children) ? children : [children];
  const first = parts[0];
  const words = typeof first === "string" ? /^(\S+)([\s\S]*)$/.exec(first) : null;
  const lead = (
    <span className="destination-link__icon" aria-hidden="true">
      {icon}
    </span>
  );
  if (words === null)
    return (
      <>
        {lead}
        {children}
      </>
    );
  return (
    <>
      <span className="destination-link__lead">
        {lead}
        {words[1]}
      </span>
      {words[2]}
      {parts.slice(1)}
    </>
  );
}
