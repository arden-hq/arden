export function ApprovalMetaLine({
  where,
  what
}: {
  where?: string | undefined;
  what?: string | undefined;
}): React.JSX.Element | null {
  if (!where && !what) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted">
      {where && <span className="font-mono text-ink-soft">{where}</span>}
      {what && <span>{what}</span>}
    </div>
  );
}
