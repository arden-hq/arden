import type { ReactElement, ReactNode } from "react";
import { Stack } from "./Layout";
import "./prose-editor-layout.css";

export function ProseEditorLayout({
  tabs,
  meta,
  hint,
  actions,
  children
}: {
  tabs: ReactNode;
  meta: ReactNode;
  hint: ReactNode;
  actions: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="prose-editor">
      <div className="prose-editor__tabs">
        {tabs}
        <Stack row nowrap push>
          {meta}
        </Stack>
      </div>
      <div className="prose-editor__body">{children}</div>
      <footer className="prose-editor__foot">
        <span className="prose-editor__hint">{hint}</span>
        {actions}
      </footer>
    </div>
  );
}
