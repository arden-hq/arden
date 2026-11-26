import "./meta-pair.css";

export function MetaPair({ start, end }: { start: string; end: string }): React.JSX.Element {
  return (
    <div className="meta-pair">
      <span>{start}</span>
      <span>{end}</span>
    </div>
  );
}
