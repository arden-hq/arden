import { RailRow } from "@/components/workspace/RailRow";
import type { ContextMenuPosition } from "@/components/ui/ContextMenu";
import { rowMenuTriggers } from "@/components/ui/rowMenu";

export function NavRow({
  icon,
  label,
  onClick,
  active = false,
  trailing,
  onMenu,
  onIntent
}: {
  icon: React.ReactNode;
  label: string;
  onClick: (event: React.MouseEvent<HTMLElement>) => void;
  onIntent?: () => void;
  active?: boolean;
  trailing?: React.ReactNode;
  onMenu?: (position: ContextMenuPosition) => void;
}): React.JSX.Element {
  return (
    <RailRow
      kind="nav"
      onClick={onClick}
      onPointerEnter={onIntent}
      onFocus={onIntent}
      {...(onMenu ? rowMenuTriggers(onMenu) : {})}
      active={active}
      mark={icon}
      label={label}
      trailing={
        trailing ? (
          <span className="text-muted [font:var(--weight-medium)_var(--workspace-rail-meta-size)/var(--workspace-rail-meta-leading)_var(--sans)] tabular-nums">
            {trailing}
          </span>
        ) : null
      }
    />
  );
}
