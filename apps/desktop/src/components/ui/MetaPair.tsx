export function MetaPair({ start, end }: { start: string; end: string }): React.JSX.Element {
  return (
    <div className="flex justify-between [font:var(--type-meta)] text-muted">
      <span>{start}</span>
      <span>{end}</span>
    </div>
  );
}
