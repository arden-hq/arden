import type { JSX, ReactNode } from "react";
import { ICON } from "@/lib/theme/icons";
import { withCssVars } from "@/lib/dom/cssVars";
import "./composer-layout.css";

const composerMetrics = withCssVars({
  "--composer-control-glyph": `${ICON.LG}px`,
  "--composer-stop-glyph": `${ICON.SM}px`
});

type ComposerLayoutRole = "full" | "compact" | "compact-inline" | "capture";

export function ComposerLayout({
  role,
  children
}: {
  role: ComposerLayoutRole;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className="composer-layout" data-composer-layout={role} style={composerMetrics}>
      {children}
    </div>
  );
}

export function ComposerInputRow({ children }: { children: ReactNode }): JSX.Element {
  return <div className="board-composer__input-row">{children}</div>;
}

export function ComposerPrelude({ children }: { children: ReactNode }): JSX.Element {
  return <div className="composer-prelude">{children}</div>;
}

export function ComposerFoot({ children }: { children: ReactNode }): JSX.Element {
  return (
    <div className="composer-foot" style={composerMetrics}>
      {children}
    </div>
  );
}

export function ComposerAttachments({ children }: { children: ReactNode }): JSX.Element {
  return <div className="composer-attachments">{children}</div>;
}

export function ComposerStack({ children }: { children: ReactNode }): JSX.Element {
  return <div className="board-composer-stack">{children}</div>;
}

export function ComposerWrap({ children }: { children: ReactNode }): JSX.Element {
  return <div className="board-composer-wrap reading-column">{children}</div>;
}
