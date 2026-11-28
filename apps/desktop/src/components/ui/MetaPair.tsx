export function MetaPair({ start, end }: { start: string; end: string }): React.JSX.Element {
  return (
    <div className="meta-pair flex justify-between type-meta text-muted">
      <span>{start}</span>
      <span>{end}</span>
    </div>
  );
}
