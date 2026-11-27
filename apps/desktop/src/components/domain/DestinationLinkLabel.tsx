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
    <span
      className="flex-none self-center w-[1em] h-[1em] me-[0.3em] inline-flex items-center justify-center text-current opacity-72 align-[-0.14em] [&>svg]:w-[0.9em] [&>svg]:h-[0.9em]"
      aria-hidden="true"
    >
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
      <span className="inline-flex items-baseline [line-height:inherit] whitespace-nowrap [text-decoration:inherit]">
        {lead}
        {words[1]}
      </span>
      {words[2]}
      {parts.slice(1)}
    </>
  );
}
