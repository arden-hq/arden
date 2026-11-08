import type { JSX, ReactNode, Ref } from "react";
import { Caption } from "@/components/ui/Caption";
import "./composer-picker.css";

export function ComposerPickerLayout({
  ref,
  children
}: {
  ref: Ref<HTMLDivElement>;
  children: ReactNode;
}): JSX.Element {
  return (
    <div ref={ref} className="command-picker surface-panel surface-popover">
      {children}
    </div>
  );
}

export function ComposerPickerSection({
  title,
  children
}: {
  title: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className="composer-picker-section">
      <Caption as="div" className="composer-picker-caption">
        {title}
      </Caption>
      {children}
    </div>
  );
}

export function ComposerPickerStatus({
  loading,
  children
}: {
  loading: boolean;
  children: ReactNode;
}): JSX.Element {
  return (
    <div
      className="composer-picker-status"
      role="status"
      aria-label={loading ? "Loading references" : undefined}
    >
      {children}
    </div>
  );
}

export function ComposerPickerFooter({ children }: { children: ReactNode }): JSX.Element {
  return <div className="composer-picker-footer">{children}</div>;
}

export function ComposerPickerHint({
  icon,
  label
}: {
  icon: ReactNode;
  label: string;
}): JSX.Element {
  return (
    <span className="composer-picker-hint">
      <span className="composer-picker-key">{icon}</span>
      <span>{label}</span>
    </span>
  );
}
