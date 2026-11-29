import "./pending-text.css";

export function PendingText({ children }: { children: string }): React.JSX.Element {
  return <span className="pending-text">{children}</span>;
}
